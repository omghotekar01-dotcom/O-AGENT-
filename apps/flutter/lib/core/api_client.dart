import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'models.dart';
import '../ui/remote_image_format.dart' show remoteImageMaxBytes;

class ApiException implements Exception {
  const ApiException(this.message, [this.statusCode]);
  final String message;
  final int? statusCode;
  @override
  String toString() => message;
}

/// A new JPEG frame. A 204 response means the already displayed frame is
/// still the newest one; the caller need not re-decode it.
class ScreenFrameUpdate {
  const ScreenFrameUpdate(this.bytes, this.sequence, {this.captureId});
  final Uint8List bytes;
  final int sequence;
  final String? captureId;
}

/// The development API uses a bearer token. Never write it into logs,
/// shared preferences, Android resources, or iOS bundles.
class AgentApi {
  AgentApi(String endpoint, String token, {HttpClient? httpClient})
      : endpoint = validateEndpoint(endpoint),
        _token = token,
        _http = httpClient ?? HttpClient() {
    if (token.trim().length < 24) {
      throw const ApiException('Operator token must contain at least 24 characters');
    }
    _http.connectionTimeout = const Duration(seconds: 10);
  }

  final Uri endpoint;
  final String _token;
  final HttpClient _http;
  HttpClient? _screenHttp;
  bool _closed = false;

  static Uri validateEndpoint(String raw) {
    final uri = Uri.tryParse(raw.trim());
    if (uri == null || !uri.hasAuthority || uri.host.isEmpty || uri.userInfo.isNotEmpty) {
      throw const ApiException('Enter a valid backend URL, e.g. https://your-server.example');
    }
    if (uri.hasQuery || uri.hasFragment || (uri.path.isNotEmpty && uri.path != '/')) {
      throw const ApiException('Enter the backend origin without a path or query');
    }
    final local = const {'localhost', '127.0.0.1', '10.0.2.2'}.contains(uri.host);
    final debug = !const bool.fromEnvironment('dart.vm.product');
    if (uri.scheme != 'https' && !(debug && local && uri.scheme == 'http')) {
      throw const ApiException('HTTPS is required outside local debug testing');
    }
    return uri;
  }

  void close() {
    _closed = true;
    _screenHttp?.close(force: true);
    _screenHttp = null;
    _http.close(force: true);
  }

  Future<Map<String, dynamic>> _request(
    String path, {
    String method = 'GET',
    Map<String, dynamic>? body,
    String? idempotencyKey,
    String? captureId,
  }) async {
    try {
      final timeout = path == "/api/ai/chat" || path == "/api/account/chat" || path.endsWith("/verify") || path == "/api/ai/refine" || path.endsWith("/messages") ? const Duration(seconds: 85) : const Duration(seconds: 15);
      final url = endpoint.resolve(path);
      final request = await _http.openUrl(method, url).timeout(timeout);
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $_token');
      request.headers.set(HttpHeaders.acceptHeader, 'application/json');
      if (captureId != null) request.headers.set('X-OAGENT-Capture-Id', captureId);
      if (idempotencyKey != null) request.headers.set('Idempotency-Key', idempotencyKey);
      if (body != null) {
        request.headers.contentType = ContentType.json;
        request.write(jsonEncode(body));
      }
      final response = await request.close().timeout(timeout);
      final text = await utf8.decoder.bind(response).join().timeout(timeout);
      Map<String, dynamic> data;
      try {
        data = Map<String, dynamic>.from(jsonDecode(text) as Map);
      } catch (_) {
        throw ApiException('Unexpected response from backend', response.statusCode);
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw ApiException(data['error']?.toString() ?? 'HTTP ${response.statusCode}', response.statusCode);
      }
      return data;
    } on SocketException {
      throw const ApiException('Cannot reach the server. Check the network and backend address.');
    } on HandshakeException {
      throw const ApiException('TLS certificate verification failed. Use a trusted HTTPS certificate.');
    } on HttpException catch (e) {
      throw ApiException('Network request failed: ${e.message}');
    }
  }

  /// Public endpoints never send a bearer token or AI provider secret.
  static Future<Map<String, dynamic>> publicAccountRequest({
    required String backend,
    required String path,
    required Map<String, dynamic> body,
  }) async {
    final origin = validateEndpoint(backend);
    if (!const {'/api/auth/register', '/api/auth/verify', '/api/auth/login',
      '/api/auth/forgot', '/api/auth/reset', '/api/auth/resend'}.contains(path)) {
      throw const ApiException('Unsupported account action');
    }
    final http = HttpClient()..connectionTimeout = const Duration(seconds: 10);
    try {
      final request = await http.postUrl(origin.resolve(path))
        .timeout(const Duration(seconds: 20));
      request.headers.contentType = ContentType.json;
      request.write(jsonEncode(body));
      final response = await request.close().timeout(const Duration(seconds: 20));
      final payload = await utf8.decoder.bind(response).join().timeout(const Duration(seconds: 20));
      final data = Map<String, dynamic>.from(jsonDecode(payload) as Map);
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw ApiException(data['error']?.toString() ?? 'Account action failed',
          response.statusCode);
      }
      return data;
    } on SocketException {
      throw const ApiException('Cannot reach the backend. Check the network and HTTPS address.');
    } on HandshakeException {
      throw const ApiException('Backend HTTPS certificate is not trusted.');
    } finally {
      http.close(force: true);
    }
  }

  Future<void> logoutPersonalSession() async {
    await _request('/api/auth/logout', method: 'POST');
  }

  Future<Map<String, dynamic>> pushDeviceStatus() =>
    _request('/api/account/push');

  Future<Map<String, dynamic>> enrollPushDevice({
    required String token, required String platform, required String label,
  }) => _request('/api/account/push',method:'POST',
    body:{'token':token,'platform':platform,'label':label});

  Future<Map<String, dynamic>> revokePushDevice(String id) =>
    _request('/api/account/push/devices/' + Uri.encodeComponent(id),
      method:'DELETE');

  Future<Map<String, dynamic>> accountInfo() => _request('/api/me');

  /// Owner-only: one-use invitation; never display operator tokens to members.
  Future<Map<String, dynamic>> createInvitation(String label) =>
      _request('/api/accounts/invitations', method: 'POST', body: {'label': label});

  Future<List<Map<String, dynamic>>> members() async {
    final response = await _request('/api/accounts/members');
    return (response['members'] as List? ?? [])
      .map((x) => Map<String, dynamic>.from(x as Map)).toList();
  }

  Future<void> revokeMember(String id) async {
    await _request('/api/accounts/members/${Uri.encodeComponent(id)}', method: 'DELETE');
  }

  /// Authenticated server-sent event stream for the OWNER. Events carry
  /// state-change notifications, not fake agent output. Always refetch task
  /// detail from the server after a notification, never trust event text as
  /// authorization to execute an action.
  Stream<Map<String, dynamic>> ownerEventStream() async* {
    final request = await _http.getUrl(endpoint.resolve('/api/stream'))
      .timeout(const Duration(seconds: 15));
    request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $_token');
    request.headers.set(HttpHeaders.acceptHeader, 'text/event-stream');
    final response = await request.close().timeout(const Duration(seconds: 15));
    if (response.statusCode != 200) {
      throw ApiException('Remote event stream unavailable',
        response.statusCode);
    }
    await for (final line in utf8.decoder.bind(response).transform(const LineSplitter())) {
      if (!line.startsWith('data: ')) continue;
      try {
        final parsed = jsonDecode(line.substring(6));
        if (parsed is Map) yield Map<String, dynamic>.from(parsed);
      } catch (_) {
        // Ignore an invalid server event; the periodic refresh is authoritative.
      }
    }
  }

  /// Consented browser screen previews. Input is a separately paired,
  /// explicitly authorized Windows capability, never implied by viewing.
  Future<Map<String, dynamic>> screenStatus() => _request('/api/screen/status');

  Future<Map<String, dynamic>> stopScreenShare({String? captureId}) =>
    _request('/api/screen/stop', method: 'POST', captureId: captureId);

  Future<Uint8List?> screenFrame() async {
    try { return (await screenFrameUpdate())?.bytes; }
    on ApiException catch (e) { if (e.statusCode == 404) return null; rethrow; }
  }

  /// Efficient incremental frame polling. Returns null on HTTP 204 when the
  /// newest frame is unchanged, or 404 when sharing has stopped. Never stores
  /// screenshot data on disk.
  Future<ScreenFrameUpdate?> screenFrameUpdate({int after = -1, String? captureId}) async {
    if (_closed) throw const ApiException('Remote gateway is disconnected');
    final parameters = <String,String>{
      if (after >= 0) 'after': after.toString(),
      if (captureId != null) 'captureId': captureId,
    };
    final url = endpoint.resolve('/api/screen/frame').replace(
      queryParameters: parameters.isEmpty ? null : parameters);
    // Separate reusable transport: a timed-out frame cannot poison commands
    // or leave the viewer's polling lock held forever.
    final client = _screenHttp ??= HttpClient()
      ..connectionTimeout = const Duration(seconds: 6);
    Future<ScreenFrameUpdate?> read() async {
      final request = await client.getUrl(url);
      request.followRedirects = false;
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $_token');
      request.headers.set(HttpHeaders.acceptHeader, 'image/jpeg');
      final response = await request.close();
      if (response.statusCode == 404) {
        await response.drain<void>();
        throw const ApiException('No fresh screen frame available', 404);
      }
      if (response.statusCode == 204) {
        await response.drain<void>();
        return null;
      }
      if (response.statusCode != 200 ||
          response.headers.contentType?.mimeType != 'image/jpeg') {
        throw ApiException('Screen preview not available', response.statusCode);
      }
      final sequence = int.tryParse(response.headers.value('x-oagent-frame-sequence') ?? '') ?? -1;
      if (sequence < 1) throw const ApiException('Invalid frame sequence');
      final chunks = BytesBuilder(copy: false);
      await for (final bytes in response) {
        chunks.add(bytes);
        if (chunks.length > 240000) {
          throw const ApiException('Invalid oversized screen frame');
        }
      }
      final jpeg = chunks.takeBytes();
      if (jpeg.length < 60 || jpeg[0] != 255 || jpeg[1] != 216 ||
          jpeg[jpeg.length - 2] != 255 || jpeg.last != 217) {
        throw const ApiException('Incomplete or invalid screen frame');
      }
      return ScreenFrameUpdate(jpeg, sequence,
        captureId: response.headers.value('x-oagent-capture-id'));
    }
    try {
      return await read().timeout(const Duration(seconds: 8));
    } catch (e) {
      client.close(force: true);
      if (identical(_screenHttp, client)) _screenHttp = null;
      if (e is TimeoutException) {
        throw const ApiException('Screen download timed out. Retrying connection.');
      }
      rethrow;
    }
  }

  /// Remote pointer/keyboard only after a user starts the visible Windows
  /// helper and enters its pairing code on this owner device. The backend
  /// does not persist keystrokes or any remote input.
  Future<Map<String, dynamic>> remoteInputStatus() =>
    _request('/api/input/status');
  Future<Map<String, dynamic>> pairRemoteInput(String code) =>
    _request('/api/input/pair', method: 'POST', body: {'code': code});
  /// A locally enrolled/visible Windows companion must already be connected.
  /// The phone still makes an explicit owner-authenticated activation request.
  Future<Map<String, dynamic>> activateTrustedRemoteInput() =>
    _request('/api/input/activate', method: 'POST');
  Future<Map<String, dynamic>> sendRemoteInput(Map<String, dynamic> action) =>
    _request('/api/input/action', method: 'POST', body: action);

  /// Sends a user-selected image to the visible Windows helper to paste into
  /// the currently focused app. Ephemeral, max 25 MB, not stored as a task.
  Future<Map<String, dynamic>> pasteImageOnLaptop(
      Uint8List bytes, String mimeType, {void Function(int, int)? onProgress}) async {
    if (bytes.isEmpty || bytes.length > remoteImageMaxBytes ||
        !const ['image/png', 'image/jpeg'].contains(mimeType)) {
      throw const ApiException('Choose a PNG/JPEG image of 25 MB or less');
    }
    HttpClientRequest? pending;
    try {
      final request = await _http.postUrl(endpoint.resolve('/api/input/image'))
        .timeout(const Duration(seconds: 15));
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $_token');
      pending = request;
      request.headers.set(HttpHeaders.contentTypeHeader, mimeType);
      request.contentLength = bytes.length;
      final clock = Stopwatch()..start();
      for (var offset = 0; offset < bytes.length;) {
        final end = min(offset + 262144, bytes.length);
        request.add(Uint8List.sublistView(bytes, offset, end));
        final remaining = const Duration(seconds: 120) - clock.elapsed;
        if (remaining <= Duration.zero) throw const ApiException('Image upload timed out. Check whether it pasted before retrying.');
        await request.flush().timeout(remaining);
        offset = end;
        onProgress?.call(offset, bytes.length);
      }
      final response = await request.close()
        .timeout(const Duration(seconds: 120));
      final text = await utf8.decoder.bind(response).join()
        .timeout(const Duration(seconds: 30));
      final payload = Map<String, dynamic>.from(jsonDecode(text) as Map);
      if (response.statusCode != 200) {
        throw ApiException(payload['error']?.toString() ??
          'Image paste failed', response.statusCode);
      }
      return payload;
    } on SocketException {
      throw const ApiException('Laptop is offline. Check your private network.');
    } on HandshakeException {
      throw const ApiException('Secure connection verification failed.');
    } on FormatException {
      throw const ApiException('Unexpected image-paste response.');
    } finally { pending?.abort(); }
  }
  Future<Map<String, dynamic>> stopRemoteInput() =>
    _request('/api/input/stop', method: 'POST');

  /// Names and statuses only from explicitly enrolled VS Code windows.
  Future<Map<String, dynamic>> vscodeWorkspaces() =>
    _request('/api/vscode/workspaces');

  /// User-initiated, ephemeral VS Code file browsing and text edits.
  /// No source file contents are persisted in backend tasks or activity.
  Future<Map<String, dynamic>> vscodeFileRequest({
    required String workerId, required String op, String path = '',
    String? content, String? expectedHash, String? newPath,
  }) => _request('/api/vscode/files/request',method:'POST',body:{
    'workerId':workerId,'op':op,'path':path,
    if(content!=null)'content':content,
    if(expectedHash!=null)'expectedHash':expectedHash,
    if(newPath!=null)'newPath':newPath,
  });

  Future<Map<String, dynamic>> vscodeFileResult(String id) =>
    _request('/api/vscode/files/${Uri.encodeComponent(id)}');

  /// Owner-only remote session, run and approval status.
  Future<Map<String, dynamic>> remoteAgentOverview() => _request('/api/remote/overview');

  // Cursor Cloud Agents v1 is scoped to the signed-in personal account.
  Future<Map<String, dynamic>> cursorStatus() => _request('/api/account/cursor');

  Future<Map<String, dynamic>> connectCursor(String apiKey) =>
    _request('/api/account/cursor', method: 'PUT', body: {'apiKey': apiKey});

  Future<Map<String, dynamic>> verifyCursor() =>
    _request('/api/account/cursor/verify', method: 'POST');

  Future<Map<String, dynamic>> disconnectCursor() =>
    _request('/api/account/cursor', method: 'DELETE');

  Future<List<Map<String, dynamic>>> cursorAgents() async {
    final response = await _request('/api/account/cursor/agents');
    return (response['agents'] as List? ?? []).map(
      (item) => Map<String, dynamic>.from(item as Map)).toList();
  }

  /// Start a real provider-hosted coding agent. The caller has separately
  /// reviewed the repo/branch, prompt and provider billing implications.
  Future<Map<String, dynamic>> createCursorAgent({
    required String prompt,
    required String repoUrl,
    String? startingRef,
    String mode = 'plan',
    bool autoCreatePR = false,
    String? requestId,
  }) {
    final random = Random.secure();
    final nonce = List<int>.generate(24, (_) => random.nextInt(256));
    return _request('/api/account/cursor/agents', method: 'POST', body: {
      'requestId': requestId ?? base64UrlEncode(nonce),
      'prompt': prompt, 'repoUrl': repoUrl,
      'mode': mode, 'autoCreatePR': autoCreatePR,
      if (startingRef != null && startingRef.isNotEmpty) 'startingRef': startingRef,
    });
  }

  Future<Map<String, dynamic>> cursorAgent(String id) =>
    _request('/api/account/cursor/agents/' + Uri.encodeComponent(id));

  Future<List<Map<String, dynamic>>> cursorArtifacts(String agentId) async {
    final response = await _request('/api/account/cursor/agents/' +
      Uri.encodeComponent(agentId) + '/artifacts');
    return (response['artifacts'] as List? ?? [])
      .map((item) => Map<String, dynamic>.from(item as Map)).toList();
  }

  Future<Map<String, dynamic>> cursorArtifactLink(
      String agentId, String artifactPath) =>
    _request('/api/account/cursor/agents/' + Uri.encodeComponent(agentId) +
      '/artifacts/download?path=' + Uri.encodeQueryComponent(artifactPath));

  Future<List<Map<String, dynamic>>> cursorRuns(String id) async {
    final response = await _request(
      '/api/account/cursor/agents/' + Uri.encodeComponent(id) + '/runs');
    return (response['runs'] as List? ?? []).map(
      (item) => Map<String, dynamic>.from(item as Map)).toList();
  }

  Future<Map<String, dynamic>> cursorRun(String agentId, String runId) =>
    _request('/api/account/cursor/agents/' + Uri.encodeComponent(agentId) +
      '/runs/' + Uri.encodeComponent(runId));

  Future<Map<String, dynamic>> cursorFollowUp({
    required String agentId,
    required String prompt,
    bool steer = false,
    String? requestId,
  }) {
    final random = Random.secure();
    final nonce = List<int>.generate(24, (_) => random.nextInt(256));
    return _request('/api/account/cursor/agents/' + Uri.encodeComponent(agentId) + '/runs',
      method: 'POST',
      body: {'prompt': prompt, 'requestId': requestId ?? base64UrlEncode(nonce),
        if (steer) 'delivery': 'steer'});
  }

  /// The private backend forwards only verified Cursor assistant/status/tool
  /// summaries. The event ID allows reconnect without replaying every delta.
  Stream<Map<String, dynamic>> cursorRunEvents(String agentId, String runId,
      {String? lastEventId}) async* {
    final path = '/api/account/cursor/agents/' + Uri.encodeComponent(agentId) +
      '/runs/' + Uri.encodeComponent(runId) + '/stream';
    final request = await _http.getUrl(endpoint.resolve(path))
      .timeout(const Duration(seconds: 20));
    request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $_token');
    request.headers.set(HttpHeaders.acceptHeader, 'text/event-stream');
    if (lastEventId != null && lastEventId.isNotEmpty) {
      request.headers.set('Last-Event-ID', lastEventId);
    }
    final response = await request.close().timeout(const Duration(seconds: 20));
    if (response.statusCode != 200) {
      throw ApiException('Cursor live stream unavailable', response.statusCode);
    }
    var name = 'message';
    String? cursor;
    final data = <String>[];
    await for (final line in utf8.decoder.bind(response).transform(const LineSplitter())) {
      if (line.isEmpty) {
        if (data.isNotEmpty) {
          try {
            final raw = jsonDecode(data.join('\n'));
            if (raw is Map) {
              yield <String, dynamic>{
                'event': name, 'id': cursor, ...Map<String, dynamic>.from(raw),
              };
            }
          } catch (_) { /* Invalid event; keep the real-state fallback. */ }
        }
        name = 'message'; cursor = null; data.clear();
      } else if (line.startsWith('event:')) {
        name = line.substring(6).trim();
      } else if (line.startsWith('id:')) {
        cursor = line.substring(3).trim();
      } else if (line.startsWith('data:')) {
        if (data.join('').length < 20000) data.add(line.substring(5).trimLeft());
      }
    }
  }

  Future<Map<String, dynamic>> cursorCancel(String agentId, String runId) =>
    _request('/api/account/cursor/agents/' + Uri.encodeComponent(agentId) +
      '/runs/' + Uri.encodeComponent(runId) + '/cancel', method: 'POST');

  Future<Map<String, dynamic>> githubStatus() => _request('/api/account/github');

  Future<Map<String, dynamic>> connectGithub(String personalAccessToken) =>
    _request('/api/account/github', method: 'PUT',
      body: {'token': personalAccessToken});

  Future<void> disconnectGithub() async {
    await _request('/api/account/github', method: 'DELETE');
  }

  Future<List<Map<String, dynamic>>> githubRepos() async {
    final result = await _request('/api/account/github/repos');
    return (result['repos'] as List? ?? [])
      .map((item) => Map<String, dynamic>.from(item as Map)).toList();
  }

  Future<Map<String, dynamic>> githubReadmeStatus() => _request('/api/account/github');

  Future<List<Map<String, dynamic>>> accountAttachments() async {
    final data = await _request('/api/account/attachments');
    return (data['attachments'] as List? ?? [])
      .map((x) => Map<String, dynamic>.from(x as Map)).toList();
  }

  Future<Map<String, dynamic>> uploadAccountAttachment({
    required String name, required String mimeType, required String base64,
  }) => _request('/api/account/attachments', method: 'POST', body: {
    'name': name, 'mimeType': mimeType, 'base64': base64,
  });

  Future<void> deleteAccountAttachment(String id) async {
    await _request('/api/account/attachments/' + Uri.encodeComponent(id),
      method: 'DELETE');
  }

  Future<Map<String, dynamic>> accountConnections() =>
      _request('/api/account/connections');

  Future<Map<String, dynamic>> setAccountConnection({
    required String provider,
    required String model,
    String? apiKey,
  }) => _request('/api/account/connections/${Uri.encodeComponent(provider)}',
      method: 'PUT', body: {
        'model': model,
        if (apiKey != null && apiKey.isNotEmpty) 'apiKey': apiKey,
      });

  Future<Map<String, dynamic>> verifyAccountConnection(String provider) =>
      _request('/api/account/connections/${Uri.encodeComponent(provider)}/verify',
        method: 'POST');

  Future<Map<String, dynamic>> deleteAccountConnection(String provider) =>
      _request('/api/account/connections/${Uri.encodeComponent(provider)}',
        method: 'DELETE');

  Future<List<Map<String, dynamic>>> accountThreads() async {
    final response = await _request('/api/account/threads');
    return (response['threads'] as List? ?? [])
      .map((x) => Map<String, dynamic>.from(x as Map)).toList();
  }

  Future<Map<String, dynamic>> accountThread(String id) =>
      _request('/api/account/threads/${Uri.encodeComponent(id)}');

  Future<Map<String, dynamic>> accountChat({
    required String provider,
    required String message,
    String? threadId,
    List<String> attachmentIds = const [],
    String? githubRepository,
  }) => _request('/api/account/chat', method: 'POST', body: {
    'provider': provider, 'agentId': 'navigator', 'message': message,
    if (threadId != null) 'threadId': threadId,
    if (attachmentIds.isNotEmpty) 'attachmentIds': attachmentIds,
    if (githubRepository != null) 'githubRepository': githubRepository,
  });

  /// Public pairing route; only works with a one-time owner-issued invitation.
  /// The claimed credential is saved by the controller in platform secure storage.
  static Future<String> claimInvitation({
    required String backend,
    required String invitationCode,
    required String displayName,
  }) async {
    final origin = validateEndpoint(backend);
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 10);
    try {
      final req = await client.postUrl(origin.resolve('/api/accounts/claim'))
        .timeout(const Duration(seconds: 15));
      req.headers.contentType = ContentType.json;
      req.write(jsonEncode({
        'invitationCode': invitationCode.trim(), 'displayName': displayName.trim(),
      }));
      final response = await req.close().timeout(const Duration(seconds: 15));
      final data = jsonDecode(await utf8.decoder.bind(response).join()) as Map;
      if (response.statusCode != 201) {
        throw ApiException(data['error']?.toString() ?? 'Invitation rejected', response.statusCode);
      }
      final token = data['token'];
      if (token is! String || token.length < 40) {
        throw const ApiException('Server returned an invalid member session');
      }
      return token;
    } on SocketException {
      throw const ApiException('Cannot reach the backend. Check Tailscale and HTTPS URL.');
    } finally {
      client.close(force: true);
    }
  }

  /// Only returns a proposed prompt. Never dispatches a task or uses tools.
  Future<String> refinePrompt(String message, {String target = 'generic'}) async {
    final result = await _request('/api/ai/refine', method: 'POST', body: {
      'message': message, 'target': target,
    });
    final proposed = result['proposed'];
    if (proposed is! String || proposed.isEmpty) {
      throw const ApiException('AI returned no proposed prompt');
    }
    return proposed;
  }

  /// Submit a turn to the exact saved Codex CLI session. The server requires
  /// explicit initial approval and enforces per-action approvals during runs.
  /// Fetch only saved user/assistant conversation text, without resuming a
  /// possibly-active Codex thread. Owner-triggered read; no API key required.
  Future<Map<String, dynamic>> loadCodexConversation({
    required String projectId, required String sessionId,
  }) => _request('/api/providers/codex/local/history',
    method:'POST',idempotencyKey:createIdempotencyKey(),
    body:{'projectId':projectId,'sessionId':sessionId});

  Future<Map<String, dynamic>> requestCodexLocalTurn({
    required String projectId,
    required String sessionId,
    required String prompt,
    required String mode,
  }) => _request('/api/providers/codex/local/turns', method: 'POST', body: {
    'projectId': projectId,
    'sessionId': sessionId,
    'prompt': prompt,
    'mode': mode,
  }, idempotencyKey: createIdempotencyKey());

  /// User confirms one exact read/edit prompt; turn is queued in the same
  /// authenticated request. Individual provider write approvals remain.
  Future<Map<String,dynamic>> sendConfirmedCodexTurn({
    required String projectId, required String sessionId,
    required String prompt, required String mode,
  }) => _request('/api/providers/codex/local/turns/confirm',
    method:'POST',idempotencyKey:createIdempotencyKey(),
    body:{'projectId':projectId,'sessionId':sessionId,'prompt':prompt,
      'mode':mode,'consent':'authorize-exact-prompt'});

  Future<Map<String, dynamic>> createSupervisedAgentTurn({
    required String workerId, required String providerKind,
    required String cwd, required String prompt,
    required String mode, String? sessionId,
  }) {
    if (!const {'claude_agent_turn', 'copilot_sdk_turn'}.contains(providerKind)) {
      throw const ApiException('Unknown agent bridge capability');
    }
    final random = Random.secure();
    final key = base64UrlEncode(List<int>.generate(24, (_) => random.nextInt(256)));
    return _request('/api/tasks', method: 'POST', idempotencyKey: key, body: {
      'workerId': workerId, 'kind': providerKind, 'cwd': cwd,
      'prompt': prompt, 'mode': mode,
      if (sessionId != null && sessionId.isNotEmpty) 'sessionId': sessionId,
    });
  }

  Future<Map<String, dynamic>> requestVscodeOpen({
    required String workerId, required String relativePath,
  }) {
    final random = Random.secure();
    final key = base64UrlEncode(List<int>.generate(24, (_) => random.nextInt(256)));
    return _request('/api/tasks',method:'POST',idempotencyKey:key,body:{
      'workerId':workerId,'kind':'vscode_open_file','relativePath':relativePath,
    });
  }

  Future<Map<String, dynamic>> taskDetail(String id) =>
      _request('/api/tasks/${Uri.encodeComponent(id)}');

  Future<Map<String, dynamic>> decideCodexAction({
    required String taskId,
    required String approvalId,
    required bool approve,
  }) => _request(
    '/api/tasks/${Uri.encodeComponent(taskId)}/approvals/${Uri.encodeComponent(approvalId)}/decision',
    method: 'POST', body: {'approve': approve});

  /// Requests a NEW Codex Cloud task via a connected laptop CLI.
  /// The backend must require a separate human approval before execution.
  Future<void> requestCodexTask({
    required String workerId,
    required String environmentId,
    required String prompt,
  }) async {
    await _request('/api/providers/codex/tasks', method: 'POST', body: {
      'workerId': workerId,
      'environmentId': environmentId,
      'prompt': prompt,
    }, idempotencyKey: createIdempotencyKey());
  }

  /// Unified project feed: real GitHub/Codex metadata and locally owned projects.
  Future<Map<String, dynamic>> projects() => _request('/api/projects');

  Future<Map<String, dynamic>> project(String id) =>
      _request('/api/projects/${Uri.encodeComponent(id)}');

  Future<Map<String, dynamic>> createProject(String title, String description) =>
      _request('/api/projects', method: 'POST', body: {
        'title': title, 'description': description,
      });

  /// Only O-AGENT-owned projects support this endpoint. Other providers
  /// expose read-only capabilities unless a documented write adapter exists.
  Future<Map<String, dynamic>> promptProject(String id, String message,
      {String agentId = 'navigator'}) =>
      _request('/api/projects/${Uri.encodeComponent(id)}/messages',
        method: 'POST', body: {'agentId': agentId, 'message': message});

  /// AI provider key stays on server; mobile only uses its operator token.
  Future<Map<String, dynamic>> aiStatus() => _request('/api/ai/status');
  Future<List<Map<String, dynamic>>> aiThreads() async {
    final data = await _request('/api/ai/threads');
    final raw = data['threads'];
    if (raw is! List) throw const ApiException('Invalid conversation list');
    return raw.map((item) => Map<String, dynamic>.from(item as Map)).toList();
  }

  Future<Map<String, dynamic>> aiThread(String id) =>
      _request('/api/ai/threads/${Uri.encodeComponent(id)}');

  Future<Map<String, dynamic>> aiChat({
    required String agentId,
    required String message,
    String? threadId,
  }) => _request('/api/ai/chat', method: 'POST', body: {
        'agentId': agentId,
        'message': message,
        if (threadId != null) 'threadId': threadId,
      });

  Future<ControlSnapshot> readState() async => ControlSnapshot.fromJson(await _request('/api/state'));

  Future<List<DomainEvent>> readEvents({int after = 0}) async {
    final data = await _request('/api/events?after=$after');
    final raw = data['events'];
    if (raw is! List) throw const ApiException('Invalid event response');
    return raw.map((e) => DomainEvent.fromJson(Map<String, dynamic>.from(e as Map))).toList(growable: false);
  }

  Future<void> submitTask({required String workerId, required String kind}) async {
    await _request('/api/tasks',
        method: 'POST',
        body: {'workerId': workerId, 'kind': kind},
        idempotencyKey: createIdempotencyKey());
  }

  Future<void> decide(String taskId, {required bool approve}) async {
    await _request('/api/tasks/${Uri.encodeComponent(taskId)}/decision',
        method: 'POST', body: {'approve': approve});
  }

  Future<void> cancel(String taskId) async {
    await _request('/api/tasks/${Uri.encodeComponent(taskId)}/cancel', method: 'POST');
  }

  static String createIdempotencyKey() {
    final random = Random.secure();
    final bytes = List<int>.generate(16, (_) => random.nextInt(256));
    return bytes.map((v) => v.toRadixString(16).padLeft(2, '0')).join();
  }
}
