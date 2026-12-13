import 'package:flutter/material.dart';
import 'package:flutter/cupertino.dart';

class OTheme {
  static const purple = Color(0xFFB1BCFF);
  static const aqua = Color(0xFF64C5B0);
  static const deep = Color(0xFF10162B);
  static const panel = Color(0xFF192341);
  static const panelElevated = Color(0xFF2A365B);

  // O-AGENT Studio: quiet paper surfaces, editorial typography and measured
  // accent colors rather than neon gradients and generic dashboard tiles.
  static const paper = Color(0xFFF3F5FC);
  static const ink = Color(0xFF141D3A);
  static const violet = Color(0xFF414ED6);
  static const lavender = Color(0xFFE7EBFF);
  static const warm = Color(0xFFF3E5D5);
  static const sage = Color(0xFFE2EEE7);
  static const hairline = Color(0xFFDFE4F3);

  // Applied on BOTH iOS and Android. Flutter's built-in Cupertino widgets
  // deliver a consistent, familiar iOS-style interaction model without
  // pretending this cross-platform app is an embedded website.
  static const CupertinoThemeData sharedCupertino = CupertinoThemeData(
    // Do not inherit Android's dark OS brightness while rendering fixed
    // light-surface Cupertino cards: it previously produced black cards
    // with dark unreadable labels (reported on physical Android hardware).
    brightness: Brightness.light,
    primaryColor: violet,
    barBackgroundColor: paper,
    scaffoldBackgroundColor: paper,
    textTheme: CupertinoTextThemeData(
      textStyle: TextStyle(color: ink, fontSize: 16),
      navTitleTextStyle: TextStyle(color: ink, fontSize: 18,
        fontWeight: FontWeight.w700),
    ),
  );

  static ThemeData studio() {
    final colors = ColorScheme.fromSeed(
      seedColor: violet,
      brightness: Brightness.light,
      surface: Colors.white,
    ).copyWith(
      primary: violet,
      onPrimary: Colors.white,
      secondary: const Color(0xFF467862),
      onSurface: ink,
      outline: hairline,
    );
    return ThemeData(
      useMaterial3: true,
      colorScheme: colors,
      scaffoldBackgroundColor: paper,
      // Native-feeling iOS navigation motion in the shared Flutter shell.
      // Keep animation and text scaling owned by the platform for accessibility.
      pageTransitionsTheme: const PageTransitionsTheme(builders: {
        TargetPlatform.iOS: CupertinoPageTransitionsBuilder(),
        TargetPlatform.android: CupertinoPageTransitionsBuilder(),
      }),
      floatingActionButtonTheme: const FloatingActionButtonThemeData(
        backgroundColor: deep,foregroundColor: Colors.white,shape: CircleBorder(),elevation: 5),
      chipTheme: const ChipThemeData(
        backgroundColor: Colors.white,selectedColor: lavender,
        side: BorderSide(color: hairline),shape: StadiumBorder()),
      dialogTheme: DialogThemeData(
        backgroundColor: Colors.white,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(16)),
      ),
      bottomSheetTheme: const BottomSheetThemeData(
        backgroundColor: Colors.white,
        showDragHandle: true,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(30))),
        constraints: BoxConstraints(maxWidth: 620),
      ),
      snackBarTheme: const SnackBarThemeData(
        behavior: SnackBarBehavior.floating,
      ),
      appBarTheme: const AppBarTheme(
        backgroundColor: paper, foregroundColor: ink,
        elevation: 0, scrolledUnderElevation: 0,
      ),
      cardTheme: CardThemeData(
        color: Colors.white,
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(21),
          side: const BorderSide(color: hairline),
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          backgroundColor: violet, foregroundColor: Colors.white,
          minimumSize: const Size(0, 48),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(17)),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: ink,
          minimumSize: const Size(0, 46),
          side: const BorderSide(color: hairline),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(17)),
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: Colors.white,
        contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 15),
        border: OutlineInputBorder(
          borderSide: const BorderSide(color: hairline),
          borderRadius: BorderRadius.circular(14),
        ),
      ),
      navigationBarTheme: NavigationBarThemeData(
        backgroundColor: paper,
        indicatorColor: lavender,
        height: 74,
        labelTextStyle: WidgetStateProperty.all(
          const TextStyle(fontSize: 11, fontWeight: FontWeight.w600),
        ),
      ),
      dividerTheme: const DividerThemeData(color: hairline),
    );
  }

  static ThemeData dark() {
    final colors = ColorScheme.fromSeed(
      seedColor: purple,
      brightness: Brightness.dark,
      surface: deep,
    ).copyWith(
      primary: purple,
      onPrimary: deep,
      secondary: aqua,
      surface: deep,
      onSurface: const Color(0xFFF2EFFB),
      outline: const Color(0xFF464156),
    );
    return ThemeData(
      useMaterial3: true,
      colorScheme: colors,
      scaffoldBackgroundColor: deep,
      appBarTheme: const AppBarTheme(backgroundColor: deep, foregroundColor: Colors.white, elevation: 0),
      cardTheme: CardThemeData(
        color: panel,
        elevation: 0,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(19), side: const BorderSide(color: Color(0xFF343043))),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: panel,
        border: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: const BorderSide(color: Color(0xFF514A62))),
        focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: const BorderSide(color: purple, width: 1.5)),
        contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 15),
      ),
      navigationBarTheme: NavigationBarThemeData(
        backgroundColor: panel,
        indicatorColor: panelElevated,
        height: 75,
        labelTextStyle: WidgetStateProperty.all(const TextStyle(fontSize: 11)),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          foregroundColor: deep,
          backgroundColor: purple,
          minimumSize: const Size(0, 48),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
        ),
      ),
      snackBarTheme: const SnackBarThemeData(behavior: SnackBarBehavior.floating),
      dividerTheme: const DividerThemeData(color: Color(0xFF343043)),
    );
  }
}
