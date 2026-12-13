import 'dart:math' as math;

import 'package:flutter/material.dart';

/// Animate the container, keeping its child (including tab scroll state) mounted.
class Entrance extends StatelessWidget {
  const Entrance({super.key, required this.child});
  final Widget child;
  @override
  Widget build(BuildContext context) {
    if (MediaQuery.disableAnimationsOf(context)) return child;
    return TweenAnimationBuilder<double>(
      tween: Tween(begin: 0, end: 1),
      duration: const Duration(milliseconds: 360),
      curve: Curves.easeOutCubic,
      child: child,
      builder: (_, value, content) => Transform.translate(
        offset: Offset(0, 10 * (1 - value)),
        child: Opacity(opacity: .65 + .35 * value, child: content),
      ),
    );
  }
}

class OrbitMark extends StatelessWidget {
  const OrbitMark({super.key, this.size = 94});
  final double size;
  @override
  Widget build(BuildContext context) => RepaintBoundary(
    child: CustomPaint(size: Size.square(size), painter: const _Ring()),
  );
}

class _Ring extends CustomPainter {
  const _Ring();
  @override
  void paint(Canvas canvas, Size size) {
    canvas.save();
    canvas.scale(size.width / 100);
    canvas.translate(50, 50);
    canvas.rotate(.48);
    const box = Rect.fromLTWH(-50, -50, 100, 100);
    canvas.drawCircle(
      Offset.zero,
      50,
      Paint()
        ..shader = const RadialGradient(
          colors: [Color(0xAA4665FF), Color(0x004665FF)],
        ).createShader(box),
    );
    final brush = Paint()..style = PaintingStyle.stroke;
    final orbit = Rect.fromCenter(center: Offset.zero, width: 106, height: 46);
    canvas.drawOval(orbit, brush..color = const Color(0x6685E7FF));
    // Nested ellipses model the highlights and inner shadow of polished glass.
    for (var i = 0; i < 22; i++) {
      final t = i / 21;
      final shade = math.sin(math.pi * t);
      canvas.drawOval(
        Rect.fromCenter(
          center: Offset(0, 2 - 4 * t),
          width: 76 - 36 * t,
          height: 92 - 36 * t,
        ),
        brush
          ..strokeWidth = 1.9
          ..shader = SweepGradient(
            colors: [
              Color.lerp(
                const Color(0xff20237d),
                const Color(0xff718fff),
                shade,
              )!,
              Color.lerp(
                const Color(0xff6b43df),
                const Color(0xffe5ccff),
                shade,
              )!,
              const Color(0xff3959dc),
              Color.lerp(const Color(0xff4e97ff), Colors.white, shade)!,
              const Color(0xff52cfff),
              Color.lerp(
                const Color(0xff20237d),
                const Color(0xff718fff),
                shade,
              )!,
            ],
          ).createShader(box),
      );
    }
    brush
      ..shader = null
      ..strokeWidth = .9
      ..color = const Color(0xffbef5ff);
    canvas.drawArc(orbit, 0, math.pi, false, brush);
    canvas.drawCircle(const Offset(36, 17), 3, Paint()..color = Colors.white);
    canvas.restore();
  }

  @override
  bool shouldRepaint(_Ring oldDelegate) => false;
}

class OrbitHeader extends StatelessWidget {
  const OrbitHeader(
    this.title,
    this.subtitle, {
    super.key,
    this.label = 'O-AGENT',
  });
  final String label, title, subtitle;
  @override
  Widget build(BuildContext context) => Entrance(
    child: Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(26),
        gradient: const LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [Color(0xff101a39), Color(0xff212f68), Color(0xff4246b2)],
        ),
        boxShadow: const [
          BoxShadow(
            color: Color(0x282c3899),
            blurRadius: 18,
            offset: Offset(0, 8),
          ),
        ],
      ),
      child: LayoutBuilder(
        builder: (context, space) {
          final art =
              space.maxWidth >= 270 &&
              MediaQuery.textScalerOf(context).scale(16) <= 20;
          return Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          label.toUpperCase(),
                          style: const TextStyle(
                            color: Color(0xffa9deff),
                            fontSize: 10.5,
                            letterSpacing: 1.5,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        const SizedBox(height: 8),
                        Text(
                          title,
                          style: TextStyle(
                            color: Colors.white,
                            fontSize: space.maxWidth < 350 ? 23 : 28,
                            height: 1.12,
                            letterSpacing: -.8,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                      ],
                    ),
                  ),
                  if (art) OrbitMark(size: space.maxWidth < 360 ? 76 : 96),
                ],
              ),
              if (subtitle.isNotEmpty) ...[
                const SizedBox(height: 10),
                Text(
                  subtitle,
                  style: const TextStyle(
                    color: Color(0xffdce5ff),
                    height: 1.4,
                    fontSize: 13,
                  ),
                ),
              ],
            ],
          );
        },
      ),
    ),
  );
}
