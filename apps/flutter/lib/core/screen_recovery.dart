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
