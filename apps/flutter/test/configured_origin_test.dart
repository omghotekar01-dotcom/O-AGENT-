import 'package:flutter_test/flutter_test.dart';
import 'package:o_agent_mobile/core/pilot_native.dart';

void main() {
  test('hosted build pins the configured HTTPS service', () {
    const official = 'https://agents.acme.test/';
    expect(configuredPilotOrigin(official, configuredOrigin: official),
        Uri.parse(official));
    expect(configuredPilotOrigin('https://other.acme.test',
        configuredOrigin: official), isNull);
    expect(configuredPilotOrigin('http://agents.acme.test',
        configuredOrigin: official), isNull);
    expect(configuredPilotOrigin(official, configuredOrigin: 'invalid'), isNull);
  });
  test('private pilot accepts the selected HTTPS origin only', () {
    expect(configuredPilotOrigin('https://laptop.test.ts.net:8443',
        configuredOrigin: ''), Uri.parse('https://laptop.test.ts.net:8443/'));
    expect(configuredPilotOrigin('http://localhost:8787',
        configuredOrigin: ''), isNull);
  });
}
