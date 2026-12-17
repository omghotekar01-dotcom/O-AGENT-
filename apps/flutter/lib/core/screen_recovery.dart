import 'dart:async';

/// Only a newly downloaded JPEG resets this deadline. Status polls and 204
/// responses cannot keep a frozen desktop visible indefinitely.
class FrameDeadline {
  Timer? _timer;
  void received(void Function() onStall) {
    cancel();
    _timer = Timer(const Duration(seconds: 4), onStall);
  }
  void cancel() {
    _timer?.cancel();
    _timer = null;
  }
}

/// Safe frame cursor and diagnostic helpers shared by both native viewers.
String? screenCaptureId(Map<String,dynamic>? status) =>
  status?['captureId']?.toString() ?? status?['startedAt']?.toString();
bool screenSessionChanged(Map<String,dynamic>? previous,Map<String,dynamic> current) =>
  screenCaptureId(previous)!=screenCaptureId(current);
String screenWaitMessage(Map<String,dynamic>? status) {
  return switch(status?['reason']){
    'expired'=>'Screen-sharing duration expired. Start a new share on your laptop.',
    'stopped'=>'Screen sharing was stopped. Start a new share on your laptop.',
    'stale_frame'=>'Laptop capture is active but frames are stale. Retrying automatically.',
    'waiting_for_first_frame'=>'Waiting for the laptop to publish its first frame.',
    _=>status?['capturing']==true?'Waiting for fresh laptop frames. Retrying.':
      'No active screen share. Select a screen on the laptop.',
  };
}
