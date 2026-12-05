import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'package:flutter/widgets.dart';
import 'package:flutter/services.dart';
import 'package:flutter_appauth/flutter_appauth.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

const nativeClientId = 'oagent-mobile';
const nativeRedirectUri = 'com.omiiii.oagent:/oauth2redirect';

class PilotFailure implements Exception {
  const PilotFailure(this.message, [this.statusCode]);
  final String message;
  final int? statusCode;
  @override
  String toString() => message;
}

Uri? privatePilotOrigin(String input) {
  final uri = Uri.tryParse(input.trim());
  if (uri == null || uri.scheme != 'https' || uri.host.isEmpty ||
      uri.userInfo.isNotEmpty || uri.hasQuery || uri.hasFragment ||
      (uri.path.isNotEmpty && uri.path != '/') ||
      uri.host == 'localhost' || uri.host == '127.0.0.1') return null;
  return Uri(scheme: 'https', host: uri.host,
      port: uri.hasPort ? uri.port : null, path: '/');
}

Map<String, dynamic> validatedPilotAuthConfig(
    Uri origin, Map<String, dynamic> data) {
  if (data['authEnabled'] != true || data['audience'] != 'oagent-api') {
    throw const PilotFailure('This server does not support O-AGENT native login.');
  }
  for (final key in ['authorizationEndpoint', 'tokenEndpoint']) {
    final value = Uri.tryParse(data[key]?.toString() ?? '');
    if (value == null || value.scheme != 'https' ||
        value.origin != origin.origin || value.userInfo.isNotEmpty ||
        value.hasFragment || value.hasQuery ||
        !value.path.startsWith('/auth/realms/oagent/protocol/openid-connect/')) {
      throw const PilotFailure('Identity endpoints differ from the private server address.');
    }
  }
  return data;
}

class PilotTokens {
  const PilotTokens({required this.accessToken,
    required this.expiresAt, this.refreshToken});
  final String accessToken;
  final String? refreshToken;
  final DateTime expiresAt;
}

abstract class PilotAuthenticator {
  Future<PilotTokens> signIn(Uri origin, Map<String, dynamic> config);
  Future<PilotTokens> renew(Uri origin, Map<String, dynamic> config, String refresh);
}

class AppAuthPilotAuthenticator implements PilotAuthenticator {
  AppAuthPilotAuthenticator([FlutterAppAuth? instance])
    : _appAuth = instance ?? const FlutterAppAuth();
  final FlutterAppAuth _appAuth;
  AuthorizationServiceConfiguration _service(Map<String, dynamic> config) =>
    AuthorizationServiceConfiguration(
      authorizationEndpoint: config['authorizationEndpoint'] as String,
      tokenEndpoint: config['tokenEndpoint'] as String);
  @override
  Future<PilotTokens> signIn(Uri origin, Map<String, dynamic> config) async {
    final answer = await _appAuth.authorizeAndExchangeCode(
      AuthorizationTokenRequest(nativeClientId, nativeRedirectUri,
        serviceConfiguration: _service(config),
        scopes: const ['openid', 'oagent-read', 'oagent-operate']));
    if (answer.accessToken == null || answer.accessToken!.isEmpty) {
      throw const PilotFailure('Secure sign-in returned no access token.');
    }
    return PilotTokens(accessToken: answer.accessToken!,
      refreshToken: answer.refreshToken,
      expiresAt: answer.accessTokenExpirationDateTime ??
        DateTime.now().add(const Duration(minutes: 5)));
  }
  @override
  Future<PilotTokens> renew(Uri origin, Map<String, dynamic> config, String refresh) async {
    final answer = await _appAuth.token(TokenRequest(nativeClientId,
      nativeRedirectUri, refreshToken: refresh,
      serviceConfiguration: _service(config)));
    if (answer.accessToken == null || answer.accessToken!.isEmpty) {
      throw const PilotFailure('Secure session expired; sign in again.');
    }
    return PilotTokens(accessToken: answer.accessToken!,
      refreshToken: answer.refreshToken ?? refresh,
      expiresAt: answer.accessTokenExpirationDateTime ??
        DateTime.now().add(const Duration(minutes: 5)));
  }
}

class StoredPilotSession {
  const StoredPilotSession(this.origin, this.refreshToken);
  final String origin, refreshToken;
}

abstract class PilotSessionStore {
  Future<StoredPilotSession?> read();
  Future<void> write(StoredPilotSession session);
  Future<void> clear();
}

class SecurePilotSessionStore implements PilotSessionStore {
  const SecurePilotSessionStore();
  static const _secure = FlutterSecureStorage();
  static const _key = 'oagent.native.pkce.session.v1';
  @override
  Future<StoredPilotSession?> read() async {
    final data = await _secure.read(key: _key);
    if (data == null) return null;
    final json = jsonDecode(data);
    if (json is! Map || json['origin'] is! String ||
        json['refreshToken'] is! String) return null;
    return StoredPilotSession(json['origin'] as String,
      json['refreshToken'] as String);
  }
  @override
  Future<void> write(StoredPilotSession session) => _secure.write(key: _key,
    value: jsonEncode({'origin': session.origin,
      'refreshToken': session.refreshToken}));
  @override
  Future<void> clear() => _secure.delete(key: _key);
}

typedef PilotRequest = Future<Map<String, dynamic>> Function(
  Uri url, String method, Map<String, dynamic>? body,
  String? bearer, Map<String, String> headers);

Future<Map<String, dynamic>> securePilotRequest(Uri url, String method,
  Map<String, dynamic>? body, String? bearer,
  Map<String, String> headers) async {
  final client = HttpClient()..connectionTimeout = const Duration(seconds: 12);
  try {
    final req = await client.openUrl(method, url).timeout(const Duration(seconds: 15));
    req.followRedirects = false;
    req.headers.set(HttpHeaders.acceptHeader, 'application/json');
    req.headers.set(HttpHeaders.cacheControlHeader, 'no-store');
    if (bearer != null) {
      req.headers.set(HttpHeaders.authorizationHeader, 'Bearer ' + bearer);
    }
    for (final pair in headers.entries) {
      req.headers.set(pair.key, pair.value);
    }
    if (body != null) {
      req.headers.contentType = ContentType.json;
      req.write(jsonEncode(body));
    }
    final response = await req.close().timeout(const Duration(seconds: 20));
    final raw = await utf8.decoder.bind(response).join();
    Map<String, dynamic> decoded;
    try {
      decoded = Map<String, dynamic>.from(jsonDecode(raw) as Map);
    } catch (_) {
      throw const PilotFailure('Backend did not return valid JSON.');
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw PilotFailure(decoded['error']?.toString() ??
        'Request rejected by backend (HTTP ' + response.statusCode.toString() + ')',
        response.statusCode);
    }
    return decoded;
  } on SocketException {
    throw const PilotFailure('Laptop unreachable. Check Tailscale, Docker and worker connectivity.');
  } on HandshakeException {
    throw const PilotFailure('Private HTTPS certificate could not be verified.');
  } on TlsException {
    throw const PilotFailure('Private HTTPS connection failed. Check Tailscale certificates and system date.');
  } on HttpException {
    throw const PilotFailure('Private server closed the connection unexpectedly. Restart the one-click PC launcher.');
  } on TimeoutException {
    throw const PilotFailure('The backend did not respond. Keep your laptop on and awake.');
  } finally {
    client.close(force: true);
  }
}
List<Map<String, dynamic>> _items(Map<String, dynamic> data, String key) {
  final raw = data[key];
  if (raw is! List) throw PilotFailure('Missing response field: ' + key);
  return raw.map((e) => Map<String, dynamic>.from(e as Map)).toList();
}
bool pilotDeviceOnline(Map<String, dynamic> d, [DateTime? now]) {
  if (d['revoked_at'] != null) return false;
  final seen = DateTime.tryParse(d['last_seen_at']?.toString() ?? '');
  final current = now ?? DateTime.now();
  return seen != null && current.difference(seen).inSeconds < 120 &&
    !seen.isAfter(current.add(const Duration(seconds: 10)));
}
String pilotPairingToken(String input, Uri server) {
  final raw = input.trim();
  final uri = Uri.tryParse(raw);
  var token = raw;
  if (uri != null && uri.scheme == 'https') {
    if (uri.origin != server.origin ||
        (uri.path.isNotEmpty && uri.path != '/') ||
        uri.hasQuery || !uri.fragment.startsWith('pair=')) {
      throw const PilotFailure('Pairing link belongs to another server.');
    }
    token = Uri.decodeComponent(uri.fragment.substring(5));
  }
  if (!RegExp(r'^oen_[A-Za-z0-9_-]{43}$').hasMatch(token)) {
    throw const PilotFailure('Invalid or expired-looking pairing link.');
  }
  return token;
}

String pilotCapabilityLabel(String kind) => switch (kind) {
  'workspace_inventory' => 'Workspace inventory',
  'codex_cli_turn' => 'Codex CLI session',
  'claude_agent_turn' => 'Claude Agent SDK',
  'copilot_sdk_turn' => 'GitHub Copilot SDK',
  'local_ai_turn' => 'O-AGENT Local AI',
  _ => kind,
};

class NativePilotController extends ChangeNotifier with WidgetsBindingObserver {
  NativePilotController({PilotRequest? request, PilotAuthenticator? auth,
    PilotSessionStore? store, DateTime Function()? now})
    : _now = now ?? DateTime.now,
      _request = request ?? securePilotRequest,
      _auth = auth ?? AppAuthPilotAuthenticator(),
      _store = store ?? const SecurePilotSessionStore() {
    WidgetsBinding.instance.addObserver(this);
  }
  final DateTime Function() _now;
  Future<PilotTokens>? _refreshInProgress;
  final PilotRequest _request;
  final PilotAuthenticator _auth;
  final PilotSessionStore _store;
  Timer? _timer;
  Uri? origin;
  Map<String, dynamic>? _config;
  PilotTokens? _tokens;
  String? error, selectedWorkspace, connectionStatus;
  Map<String, dynamic> me = {};
  List<Map<String, dynamic>> devices = [], runs = [], approvals = [],
    sessions = [], providerSessions = [];
  bool busy = false, syncing = false;
  bool hasSavedSession = false;
  bool _restoring = false;
  bool _rememberDevice = false;
  bool get connected => origin != null && _tokens != null && me.isNotEmpty;
  int get onlineDevices => devices.where(pilotDeviceOnline).length;
  int get activeRuns => runs.where((r) =>
    ['queued', 'running', 'waiting_for_approval',
      'waiting_for_tool', 'needs_recovery'].contains(r['status'])).length;

  Future<Map<String, dynamic>> _readConfig(Uri target) async =>
    validatedPilotAuthConfig(target, await _request(
      target.resolve('/v1/public-config'), 'GET', null, null, const {}));

  // A read-only preflight using the same HTTPS transport as native login.
  // It never requests or persists owner credentials.
  Future<void> testConnection(String address) async {
    if (busy) return;
    final target = privatePilotOrigin(address);
    if (target == null) {
      connectionStatus = null;
      error = 'Enter the private HTTPS address printed by START-O-AGENT.cmd.';
      notifyListeners();
      return;
    }
    busy = true; error = null; connectionStatus = null; notifyListeners();
    var stage = 'health';
    try {
      final health = await _request(target.resolve('/health/ready'),
        'GET', null, null, const {});
      if (health['status'] != 'ready' ||
          health['database'] != 'connected') {
        throw const PilotFailure('Private server responded, but its database is not ready. Keep the PC launcher running and check its [FIX] report.');
      }
      stage = 'configuration';
      await _readConfig(target);
      stage = 'identity';
      final identity = await _request(target.resolve(
        '/auth/realms/oagent/.well-known/openid-configuration'),
        'GET', null, null, const {});
      if (identity['issuer'] != target.origin + '/auth/realms/oagent' ||
          identity['authorization_endpoint'] is! String ||
          identity['jwks_uri'] is! String) {
        throw const PilotFailure('The identity service returned an unexpected issuer. Check the PC HTTPS address and Keycloak configuration.');
      }
      connectionStatus = 'Private HTTPS, database and identity checks passed. You can now sign in.';
    } catch (e) {
      error = pilotLoginStageError(e, stage);
    } finally {
      busy = false; notifyListeners();
    }
  }

  void clearLoginFeedback() {
    if (error == null && connectionStatus == null) return;
    error = null; connectionStatus = null; notifyListeners();
  }

  Future<void> signIn(String address, {bool rememberDevice = false}) async {
    if (busy) return;
    final target = privatePilotOrigin(address);
    if (target == null) {
      error = 'Enter your exact private HTTPS O-AGENT address.';
      notifyListeners(); return;
    }
    busy = true; error = null; connectionStatus = null; notifyListeners();
    var stage = 'configuration';
    try {
      final cfg = await _readConfig(target);
      stage = 'android-auth';
      final tokens = await _auth.signIn(target, cfg);
      origin = target; _config = cfg; _tokens = tokens;
      stage = 'account';
      me = await _api('/v1/me');
      stage = 'phone-storage';
      if (rememberDevice && tokens.refreshToken != null) {
        await _store.write(StoredPilotSession(target.origin, tokens.refreshToken!));
      } else {
        await _store.clear();
      }
      _rememberDevice = rememberDevice;
      hasSavedSession = rememberDevice && tokens.refreshToken != null;
      _startPolling();
      await refresh();
    } catch (e) {
      error = pilotLoginStageError(e, stage); _tokens = null; me = {};
      _rememberDevice = false;
    } finally {
      busy = false; notifyListeners();
    }
  }

  Future<void> restore() async {
    if (busy || connected || _restoring) return;
    _restoring = true;
    try {
      final saved = await _store.read();
      if (busy || connected) return;
      hasSavedSession = saved != null;
      if (saved == null) return;
      final target = privatePilotOrigin(saved.origin);
      if (target == null) {
        hasSavedSession = false;
        return;
      }
      // Keep the saved address visible even if the PC is offline.
      origin = target;
      busy = true; error = null; connectionStatus = null; notifyListeners();
      final config = await _readConfig(target);
      final fresh = await _auth.renew(target, config, saved.refreshToken);
      origin = target; _config = config; _tokens = fresh;
      _rememberDevice = true;
      me = await _api('/v1/me');
      if (fresh.refreshToken != null) {
        await _store.write(StoredPilotSession(target.origin, fresh.refreshToken!));
      }
      _startPolling();
      await refresh();
    } catch (e) {
      // Offline login recovery must not delete encrypted credentials.
      error = pilotFriendlyError(e); _tokens = null; me = {};
    } finally {
      _restoring = false;
      busy = false; notifyListeners();
    }
  }

  Future<String> _bearer() async {
    final current = _tokens;
    if (current == null || origin == null || _config == null) {
      throw const PilotFailure('Sign in securely to continue.');
    }
    if (_now().isBefore(
        current.expiresAt.subtract(const Duration(seconds: 45)))) {
      return current.accessToken;
    }
    if (current.refreshToken == null) {
      throw const PilotFailure('Your session expired. Sign in again.');
    }
    // All parallel native requests must share the same OAuth refresh.
    // Reusing a rotating refresh token simultaneously can invalidate login.
    final pending = _refreshInProgress;
    if (pending != null) return (await pending).accessToken;
    final epoch = _scopeEpoch;
    final renewal = _auth.renew(origin!, _config!, current.refreshToken!);
    _refreshInProgress = renewal;
    try {
      final renewed = await renewal;
      if (epoch != _scopeEpoch) throw const PilotFailure('Account changed during sign-in renewal.');
      _tokens = renewed;
      // Never persist a refreshed key unless the owner chose Remember.
      if (_rememberDevice && renewed.refreshToken != null) {
        await _store.write(StoredPilotSession(origin!.origin, renewed.refreshToken!));
      }
      return renewed.accessToken;
    } finally {
      if (identical(_refreshInProgress,renewal)) _refreshInProgress = null;
    }
  }
  String get sessionScope => [origin?.origin,me['tenantId'],me['subject'],selectedWorkspace,_scopeEpoch].join('|');
  int _scopeEpoch = 0;
  Future<Map<String, dynamic>> _api(String path, {
    String method = 'GET', Map<String, dynamic>? body,
    Map<String, String> headers = const {},
  }) async {
    if (origin == null) {
      throw const PilotFailure('Your private backend address is not configured.');
    }
    final target = origin!;
    final workspace = selectedWorkspace;
    final epoch = _scopeEpoch;
    final token = await _bearer();
    if (epoch != _scopeEpoch || origin != target || workspace != selectedWorkspace) {
      throw const PilotFailure('Account or workspace changed. Reopen the operation.');
    }
    final result = await _request(target.resolve(path), method, body, token, {
      if (workspace != null) 'x-oagent-workspace': workspace,
      ...headers,
    });
    if (epoch != _scopeEpoch || origin != target || workspace != selectedWorkspace) {
      throw const PilotFailure('Account or workspace changed. Discarded old response.');
    }
    return result;
  }
  Future<List<Map<String,dynamic>>> conversationLinks() async {
    if (!connected || me['role'] != 'owner') return [];
    return _items(await _api('/v1/conversation-links'), 'links');
  }
  Future<void> saveConversationLink({required String provider, required String title,
    required String project, required String url}) async {
    await _api('/v1/conversation-links', method: 'POST', body: {
      'provider':provider,'title':title,'project':project,'url':url});
  }
  Future<void> removeConversationLink(String id) async {
    if (!RegExp(r'^[0-9a-f-]{36}
    if (!connected || syncing) return;
    syncing = true;
    if (!silent) notifyListeners();
    try {
      final responses = await Future.wait([
        _api('/v1/devices'), _api('/v1/runs'), _api('/v1/approvals'),
      ]);
      devices = _items(responses[0], 'devices');
      runs = _items(responses[1], 'runs');
      approvals = _items(responses[2], 'approvals');
      try {
        final saved = await _api('/v1/sessions');
        sessions = _items(saved, 'sessions');
        error = null;
      } on PilotFailure catch (e) {
        if (e.statusCode != 404) rethrow;
        sessions = [];
        error = 'The laptop backend needs the saved-session update. '
          'Your existing devices, runs and approvals remain accessible.';
      }
      try {
        final sdk = await _api('/v1/provider-sessions');
        providerSessions = _items(sdk,'sessions');
      } on PilotFailure catch (e) {
        if(e.statusCode != 404) rethrow;
        providerSessions = [];
        // Earlier private pilots can still display existing runs and devices.
      }
    } catch (e) {
      error = pilotFriendlyError(e);
    } finally {
      syncing = false; notifyListeners();
    }
  }
  Future<List<Map<String,dynamic>>> providerHistory({
    required String kind, required String deviceId,
    required String sessionId,
  }) async {
    if(!const ['claude_agent_turn','copilot_sdk_turn'].contains(kind) ||
       !RegExp(r'^[0-9a-f-]{36}$').hasMatch(deviceId) ||
       !RegExp(r'^[A-Za-z0-9_-]{8,120}$').hasMatch(sessionId)){
      throw const PilotFailure('Invalid verified SDK conversation.');
    }
    final path='/v1/provider-sessions/' + kind + '/' +
      Uri.encodeComponent(sessionId) + '?deviceId=' +
      Uri.encodeQueryComponent(deviceId);
    final result=await _api(path);
    return _items(result,'turns');
  }
  Future<Map<String, dynamic>> runDetail(String id) =>
    _api('/v1/runs/' + Uri.encodeComponent(id));
  Future<List<Map<String, dynamic>>> runEvents(String id) async {
    final history=<Map<String,dynamic>>[];
    var cursor=0;
    for(var page=0;page<6;page++){
      final response=await _api('/v1/runs/' +
        Uri.encodeComponent(id) + '/events?after=' + cursor.toString());
      final entries=_items(response,'events');
      history.addAll(entries);
      final next=int.tryParse(response['nextCursor']?.toString() ?? '');
      if(entries.length<100 || next==null || next<=cursor)break;
      cursor=next;
    }
    return history;
  }
  Future<Map<String,dynamic>> requestTurn({
    required Map<String, dynamic> device, required String kind,
    required String mode, required String prompt, String? sessionId,
  }) async {
    if (!connected) throw const PilotFailure('Sign in securely first.');
    if (kind == 'local_ai_turn' && (mode != 'read_only' || sessionId != null)) {
      throw const PilotFailure('Local AI accepts fresh read-only text tasks only.');
    }
    if (!pilotDeviceOnline(device)) {
      throw const PilotFailure('Laptop worker is offline. Keep the worker terminal running.');
    }
    if (!((device['capabilities'] as List?)?.contains(kind) ?? false)) {
      throw const PilotFailure('This worker has not enabled that provider adapter.');
    }
    Map<String, dynamic>? verified;
    if (kind == 'codex_cli_turn') {
      for (final found in sessions) {
        if (found['sessionId'] == sessionId &&
            found['deviceId'] == device['id']) {
          verified = found;
          break;
        }
      }
      if (verified == null) {
        throw const PilotFailure('Select an actual discovered Codex session on this laptop.');
      }
      final lastSync = DateTime.tryParse(verified['syncedAt']?.toString() ?? '');
      if (lastSync == null ||
          DateTime.now().difference(lastSync).inMinutes > 5) {
        throw const PilotFailure('Saved Codex list is stale. Refresh while the laptop worker is online.');
      }
    }
    Map<String,dynamic>? sdk;
    if(sessionId != null &&
       const ['claude_agent_turn','copilot_sdk_turn'].contains(kind)){
      for(final found in providerSessions){
        if(found['sessionId']==sessionId &&
           found['deviceId']==device['id'] && found['kind']==kind){
          sdk=found;
          break;
        }
      }
      if(sdk==null){
        throw const PilotFailure('Select a verified saved SDK session for this worker, or start a new approved session.');
      }
    }
    final cwd = kind == 'codex_cli_turn'
      ? verified!['cwd']?.toString() ?? ''
      : sdk != null ? sdk['cwd']?.toString() ?? ''
      : device['workspace_root']?.toString() ?? '';
    if (kind != 'workspace_inventory' && cwd.isEmpty) {
      throw const PilotFailure('Worker has not verified an enrolled project folder.');
    }
    final created = await _api('/v1/runs', method: 'POST',
      headers: {'idempotency-key': _requestKey()},
      body: {'deviceId': device['id'], 'kind': kind, 'mode': mode,
        'prompt': prompt, 'cwd': cwd,
        if (sessionId != null && sessionId.isNotEmpty) 'sessionId': sessionId});
    await refresh();
    // The server, not the mobile UI, decides whether this is already
    // queued by its verified owner or requires independent approval.
    return created;
  }
  Future<void> cancelRun(String id) async {
    if (!RegExp(r'^[0-9a-f-]{36}' + r'$').hasMatch(id)) {
      throw const PilotFailure('Invalid supervised run identifier.');
    }
    await _api('/v1/runs/' + Uri.encodeComponent(id) + '/cancel',
      method: 'POST', body: {});
    await refresh();
  }
  Future<void> acknowledgeInterruptedRun(String id) async {
    if (!RegExp(r'^[0-9a-f-]{36}' + r'$').hasMatch(id)) {
      throw const PilotFailure('Invalid interrupted run identifier.');
    }
    await _api('/v1/runs/' + Uri.encodeComponent(id) +
      '/resolve-interrupted',method: 'POST',
      body: {'confirm':'MARK_INTERRUPTED_RUN_FAILED'});
    await refresh();
  }
  Future<void> decide(Map<String, dynamic> item, bool approve) async {
    final id = item['id']?.toString() ?? '';
    final hash = item['action_hash']?.toString() ?? '';
    if (!RegExp(r'^[a-f0-9-]{36}$').hasMatch(id) ||
        !RegExp(r'^[a-f0-9]{64}$').hasMatch(hash)) {
      throw const PilotFailure('Approval fingerprint is missing or invalid.');
    }
    if (approve && item['actionable'] != true) {
      throw const PilotFailure('Request is no longer safe to approve.');
    }
    await _api('/v1/approvals/' + Uri.encodeComponent(id) + '/decision',
      method: 'POST',
      body: {'approve': approve, 'expectedActionHash': hash});
    await refresh();
  }
  Future<Map<String, dynamic>> inspectPairing(String link) async {
    if (me['role'] != 'owner' || origin == null) {
      throw const PilotFailure('Only a signed-in owner can enroll a worker.');
    }
    return _api('/v1/devices/enrollments/inspect', method: 'POST',
      body: {'pairingToken': pilotPairingToken(link, origin!)});
  }
  Future<void> approvePairing(String link, String expectedFingerprint) async {
    if (me['role'] != 'owner' || origin == null) {
      throw const PilotFailure('Only the workspace owner may approve enrollment.');
    }
    if (!RegExp(r'^[a-f0-9]{24}$').hasMatch(expectedFingerprint)) {
      throw const PilotFailure('Worker fingerprint is not valid.');
    }
    await _api('/v1/devices/enrollments/approve', method: 'POST',
      body: {'pairingToken': pilotPairingToken(link, origin!),
        'expectedFingerprint': expectedFingerprint});
    await refresh();
  }

  Future<void> revokeDevice(Map<String, dynamic> device) async {
    if (me['role'] != 'owner') {
      throw const PilotFailure('Only the owner can revoke a trusted device.');
    }
    final id = device['id']?.toString() ?? '';
    if (!RegExp(r'^[0-9a-f-]{36}' + r'$').hasMatch(id)) {
      throw const PilotFailure('Device identifier was not verified.');
    }
    await _api('/v1/devices/' + Uri.encodeComponent(id) + '/revoke',
      method: 'POST', body: {});
    await refresh();
  }
  Future<void> signOut() async {
    _timer?.cancel();
    _scopeEpoch++;
    _tokens = null;
    await _store.clear();
    _tokens = null; _config = null; me = {};
    _refreshInProgress = null;
    _rememberDevice = false;
    hasSavedSession = false;
    devices = []; runs = []; approvals = []; sessions = []; providerSessions = [];
    error = null; selectedWorkspace = null; notifyListeners();
  }
  void _startPolling() {
    _timer?.cancel();
    _timer = Timer.periodic(const Duration(seconds: 6),
      (_) => refresh(silent: true));
  }
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused) _timer?.cancel();
    if (state == AppLifecycleState.resumed && connected) {
      _startPolling();
      unawaited(refresh());
    }
  }
  @override
  void dispose() {
    _timer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }
}

String pilotFriendlyError(Object error) {
  if (error is PilotFailure) return error.message;
  if (error is HandshakeException || error is TlsException) {
    return 'Private HTTPS certificate check failed. Check Tailscale certificates and your phone clock.';
  }
  if (error is SocketException) {
    return 'Cannot reach your private PC. Check Tailscale VPN on your phone and START-O-AGENT.cmd on the laptop.';
  }
  if (error is TimeoutException) {
    return 'Private server timed out. Keep the PC awake and retry.';
  }
  if (error is HttpException) {
    return 'Private server connection ended unexpectedly. Check the one-click launcher.';
  }
  return 'Secure operation failed. Check your private server or sign in again.';
}

/// Safe, stage-specific login guidance. Do not display raw platform exceptions:
/// they can contain internal URLs, OAuth codes or other sensitive data.
String pilotLoginStageError(Object error, String stage) {
  if (error is PilotFailure) {
    if (error.statusCode == 401 || error.statusCode == 403) {
      return 'Your O-AGENT account was not authorized. Sign in again and confirm your PC owner account (HTTP ${error.statusCode}).';
    }
    if (error.statusCode == 404 && stage == 'configuration') {
      return 'The private server is missing /v1/public-config. Start the updated secure pilot with START-O-AGENT.cmd.';
    }
    return error.message;
  }
  if (error is HandshakeException || error is TlsException ||
      error is SocketException || error is TimeoutException ||
      error is HttpException) {
    return pilotFriendlyError(error);
  }
  switch (stage) {
    case 'health':
      return 'Cannot verify PC health (NET-01). Check Tailscale VPN on both devices and restart START-O-AGENT.cmd.';
    case 'configuration':
      return 'Cannot read native login configuration (API-02). Confirm the PC launcher reports [PASS] and the private URL is correct.';
    case 'identity':
      return 'Cannot reach Keycloak identity service (ID-03). Check Tailscale HTTPS and the PC launcher identity check.';
    case 'android-auth':
      if (error is PlatformException) {
        if (error.code == 'no_browser_available') {
          return 'No compatible secure Android browser is available (AUTH-BROWSER). Install or enable Chrome and retry.';
        }
        if (error.code == 'null_activity') {
          return 'Android sign-in was interrupted (AUTH-ACTIVITY). Reopen O-AGENT and try again.';
        }
        return 'Android secure sign-in failed to open or return (AUTH-04). Update Chrome, verify the native OAuth client in START-O-AGENT.cmd, and retry.';
      }
      return 'Secure sign-in could not finish (AUTH-04). Test the private connection; if it passes, check Keycloak mobile login and the Android browser callback.';
    case 'account':
      return 'Sign-in returned, but your O-AGENT account could not be verified (AUTH-05). Check the PC identity service and signed-in account.';
    case 'phone-storage':
      return 'Android secure session storage failed (PHONE-06). Try signing in with Remember this phone unchecked.';
    default:
      return pilotFriendlyError(error);
  }
}
String _requestKey() {
  final secure = Random.secure();
  return base64UrlEncode(List<int>.generate(24, (_) => secure.nextInt(256)))
    .replaceAll('=', '');
}
).hasMatch(id)) {
      throw const PilotFailure('Invalid conversation link ID.');
    }
    await _api('/v1/conversation-links/' + Uri.encodeComponent(id), method: 'DELETE');
  }
  Future<void> refresh({bool silent = false}) async {
    if (!connected || syncing) return;
    syncing = true;
    if (!silent) notifyListeners();
    try {
      final responses = await Future.wait([
        _api('/v1/devices'), _api('/v1/runs'), _api('/v1/approvals'),
      ]);
      devices = _items(responses[0], 'devices');
      runs = _items(responses[1], 'runs');
      approvals = _items(responses[2], 'approvals');
      try {
        final saved = await _api('/v1/sessions');
        sessions = _items(saved, 'sessions');
        error = null;
      } on PilotFailure catch (e) {
        if (e.statusCode != 404) rethrow;
        sessions = [];
        error = 'The laptop backend needs the saved-session update. '
          'Your existing devices, runs and approvals remain accessible.';
      }
      try {
        final sdk = await _api('/v1/provider-sessions');
        providerSessions = _items(sdk,'sessions');
      } on PilotFailure catch (e) {
        if(e.statusCode != 404) rethrow;
        providerSessions = [];
        // Earlier private pilots can still display existing runs and devices.
      }
    } catch (e) {
      error = pilotFriendlyError(e);
    } finally {
      syncing = false; notifyListeners();
    }
  }
  Future<List<Map<String,dynamic>>> providerHistory({
    required String kind, required String deviceId,
    required String sessionId,
  }) async {
    if(!const ['claude_agent_turn','copilot_sdk_turn'].contains(kind) ||
       !RegExp(r'^[0-9a-f-]{36}$').hasMatch(deviceId) ||
       !RegExp(r'^[A-Za-z0-9_-]{8,120}$').hasMatch(sessionId)){
      throw const PilotFailure('Invalid verified SDK conversation.');
    }
    final path='/v1/provider-sessions/' + kind + '/' +
      Uri.encodeComponent(sessionId) + '?deviceId=' +
      Uri.encodeQueryComponent(deviceId);
    final result=await _api(path);
    return _items(result,'turns');
  }
  Future<Map<String, dynamic>> runDetail(String id) =>
    _api('/v1/runs/' + Uri.encodeComponent(id));
  Future<List<Map<String, dynamic>>> runEvents(String id) async {
    final history=<Map<String,dynamic>>[];
    var cursor=0;
    for(var page=0;page<6;page++){
      final response=await _api('/v1/runs/' +
        Uri.encodeComponent(id) + '/events?after=' + cursor.toString());
      final entries=_items(response,'events');
      history.addAll(entries);
      final next=int.tryParse(response['nextCursor']?.toString() ?? '');
      if(entries.length<100 || next==null || next<=cursor)break;
      cursor=next;
    }
    return history;
  }
  Future<Map<String,dynamic>> requestTurn({
    required Map<String, dynamic> device, required String kind,
    required String mode, required String prompt, String? sessionId,
  }) async {
    if (!pilotDeviceOnline(device)) {
      throw const PilotFailure('Laptop worker is offline. Keep the worker terminal running.');
    }
    if (!((device['capabilities'] as List?)?.contains(kind) ?? false)) {
      throw const PilotFailure('This worker has not enabled that provider adapter.');
    }
    Map<String, dynamic>? verified;
    if (kind == 'codex_cli_turn') {
      for (final found in sessions) {
        if (found['sessionId'] == sessionId &&
            found['deviceId'] == device['id']) {
          verified = found;
          break;
        }
      }
      if (verified == null) {
        throw const PilotFailure('Select an actual discovered Codex session on this laptop.');
      }
      final lastSync = DateTime.tryParse(verified['syncedAt']?.toString() ?? '');
      if (lastSync == null ||
          DateTime.now().difference(lastSync).inMinutes > 5) {
        throw const PilotFailure('Saved Codex list is stale. Refresh while the laptop worker is online.');
      }
    }
    Map<String,dynamic>? sdk;
    if(sessionId != null &&
       const ['claude_agent_turn','copilot_sdk_turn'].contains(kind)){
      for(final found in providerSessions){
        if(found['sessionId']==sessionId &&
           found['deviceId']==device['id'] && found['kind']==kind){
          sdk=found;
          break;
        }
      }
      if(sdk==null){
        throw const PilotFailure('Select a verified saved SDK session for this worker, or start a new approved session.');
      }
    }
    final cwd = kind == 'codex_cli_turn'
      ? verified!['cwd']?.toString() ?? ''
      : sdk != null ? sdk['cwd']?.toString() ?? ''
      : device['workspace_root']?.toString() ?? '';
    if (kind != 'workspace_inventory' && cwd.isEmpty) {
      throw const PilotFailure('Worker has not verified an enrolled project folder.');
    }
    final created = await _api('/v1/runs', method: 'POST',
      headers: {'idempotency-key': _requestKey()},
      body: {'deviceId': device['id'], 'kind': kind, 'mode': mode,
        'prompt': prompt, 'cwd': cwd,
        if (sessionId != null && sessionId.isNotEmpty) 'sessionId': sessionId});
    await refresh();
    // The server, not the mobile UI, decides whether this is already
    // queued by its verified owner or requires independent approval.
    return created;
  }
  Future<void> cancelRun(String id) async {
    if (!RegExp(r'^[0-9a-f-]{36}' + r'$').hasMatch(id)) {
      throw const PilotFailure('Invalid supervised run identifier.');
    }
    await _api('/v1/runs/' + Uri.encodeComponent(id) + '/cancel',
      method: 'POST', body: {});
    await refresh();
  }
  Future<void> acknowledgeInterruptedRun(String id) async {
    if (!RegExp(r'^[0-9a-f-]{36}' + r'$').hasMatch(id)) {
      throw const PilotFailure('Invalid interrupted run identifier.');
    }
    await _api('/v1/runs/' + Uri.encodeComponent(id) +
      '/resolve-interrupted',method: 'POST',
      body: {'confirm':'MARK_INTERRUPTED_RUN_FAILED'});
    await refresh();
  }
  Future<void> decide(Map<String, dynamic> item, bool approve) async {
    final id = item['id']?.toString() ?? '';
    final hash = item['action_hash']?.toString() ?? '';
    if (!RegExp(r'^[a-f0-9-]{36}$').hasMatch(id) ||
        !RegExp(r'^[a-f0-9]{64}$').hasMatch(hash)) {
      throw const PilotFailure('Approval fingerprint is missing or invalid.');
    }
    if (approve && item['actionable'] != true) {
      throw const PilotFailure('Request is no longer safe to approve.');
    }
    await _api('/v1/approvals/' + Uri.encodeComponent(id) + '/decision',
      method: 'POST',
      body: {'approve': approve, 'expectedActionHash': hash});
    await refresh();
  }
  Future<Map<String, dynamic>> inspectPairing(String link) async {
    if (me['role'] != 'owner' || origin == null) {
      throw const PilotFailure('Only a signed-in owner can enroll a worker.');
    }
    return _api('/v1/devices/enrollments/inspect', method: 'POST',
      body: {'pairingToken': pilotPairingToken(link, origin!)});
  }
  Future<void> approvePairing(String link, String expectedFingerprint) async {
    if (me['role'] != 'owner' || origin == null) {
      throw const PilotFailure('Only the workspace owner may approve enrollment.');
    }
    if (!RegExp(r'^[a-f0-9]{24}$').hasMatch(expectedFingerprint)) {
      throw const PilotFailure('Worker fingerprint is not valid.');
    }
    await _api('/v1/devices/enrollments/approve', method: 'POST',
      body: {'pairingToken': pilotPairingToken(link, origin!),
        'expectedFingerprint': expectedFingerprint});
    await refresh();
  }

  Future<void> revokeDevice(Map<String, dynamic> device) async {
    if (me['role'] != 'owner') {
      throw const PilotFailure('Only the owner can revoke a trusted device.');
    }
    final id = device['id']?.toString() ?? '';
    if (!RegExp(r'^[0-9a-f-]{36}' + r'$').hasMatch(id)) {
      throw const PilotFailure('Device identifier was not verified.');
    }
    await _api('/v1/devices/' + Uri.encodeComponent(id) + '/revoke',
      method: 'POST', body: {});
    await refresh();
  }
  Future<void> signOut() async {
    _timer?.cancel();
    await _store.clear();
    _tokens = null; _config = null; me = {};
    _refreshInProgress = null;
    _rememberDevice = false;
    hasSavedSession = false;
    devices = []; runs = []; approvals = []; sessions = []; providerSessions = [];
    error = null; selectedWorkspace = null; notifyListeners();
  }
  void _startPolling() {
    _timer?.cancel();
    _timer = Timer.periodic(const Duration(seconds: 6),
      (_) => refresh(silent: true));
  }
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused) _timer?.cancel();
    if (state == AppLifecycleState.resumed && connected) {
      _startPolling();
      unawaited(refresh());
    }
  }
  @override
  void dispose() {
    _timer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }
}

String pilotFriendlyError(Object error) {
  if (error is PilotFailure) return error.message;
  if (error is HandshakeException || error is TlsException) {
    return 'Private HTTPS certificate check failed. Check Tailscale certificates and your phone clock.';
  }
  if (error is SocketException) {
    return 'Cannot reach your private PC. Check Tailscale VPN on your phone and START-O-AGENT.cmd on the laptop.';
  }
  if (error is TimeoutException) {
    return 'Private server timed out. Keep the PC awake and retry.';
  }
  if (error is HttpException) {
    return 'Private server connection ended unexpectedly. Check the one-click launcher.';
  }
  return 'Secure operation failed. Check your private server or sign in again.';
}

/// Safe, stage-specific login guidance. Do not display raw platform exceptions:
/// they can contain internal URLs, OAuth codes or other sensitive data.
String pilotLoginStageError(Object error, String stage) {
  if (error is PilotFailure) {
    if (error.statusCode == 401 || error.statusCode == 403) {
      return 'Your O-AGENT account was not authorized. Sign in again and confirm your PC owner account (HTTP ${error.statusCode}).';
    }
    if (error.statusCode == 404 && stage == 'configuration') {
      return 'The private server is missing /v1/public-config. Start the updated secure pilot with START-O-AGENT.cmd.';
    }
    return error.message;
  }
  if (error is HandshakeException || error is TlsException ||
      error is SocketException || error is TimeoutException ||
      error is HttpException) {
    return pilotFriendlyError(error);
  }
  switch (stage) {
    case 'health':
      return 'Cannot verify PC health (NET-01). Check Tailscale VPN on both devices and restart START-O-AGENT.cmd.';
    case 'configuration':
      return 'Cannot read native login configuration (API-02). Confirm the PC launcher reports [PASS] and the private URL is correct.';
    case 'identity':
      return 'Cannot reach Keycloak identity service (ID-03). Check Tailscale HTTPS and the PC launcher identity check.';
    case 'android-auth':
      if (error is PlatformException) {
        if (error.code == 'no_browser_available') {
          return 'No compatible secure Android browser is available (AUTH-BROWSER). Install or enable Chrome and retry.';
        }
        if (error.code == 'null_activity') {
          return 'Android sign-in was interrupted (AUTH-ACTIVITY). Reopen O-AGENT and try again.';
        }
        return 'Android secure sign-in failed to open or return (AUTH-04). Update Chrome, verify the native OAuth client in START-O-AGENT.cmd, and retry.';
      }
      return 'Secure sign-in could not finish (AUTH-04). Test the private connection; if it passes, check Keycloak mobile login and the Android browser callback.';
    case 'account':
      return 'Sign-in returned, but your O-AGENT account could not be verified (AUTH-05). Check the PC identity service and signed-in account.';
    case 'phone-storage':
      return 'Android secure session storage failed (PHONE-06). Try signing in with Remember this phone unchecked.';
    default:
      return pilotFriendlyError(error);
  }
}
String _requestKey() {
  final secure = Random.secure();
  return base64UrlEncode(List<int>.generate(24, (_) => secure.nextInt(256)))
    .replaceAll('=', '');
}
