import 'package:material_ui/material_ui.dart';

/// The approved Mobile visual vocabulary. No seeded colours or local palettes.
abstract final class HelpyDesign {
  static const background = Color(0xFFF1F0E9);
  static const panel = Color(0xFFEFF5F1);
  static const unread = Color(0xFFDAE3DB);
  static const text = Color(0xFF171D1B);
  static const secondaryText = Color(0xFF3F4946);
  static const accent = Color(0xFF066B5B);
  static const cardBorder = Color(0xFFBFC9C4);
  static const controlBorder = Color(0xFF6F7976);
  static const error = Color(0xFF8A3622);
  static const radius = 12.0;
  static const screenPadding = 16.0;
  static const cardPadding = 12.0;
  static const gap = 8.0;
  static const touch = 48.0;
  static const icon = 24.0;
  static const toolbar = 56.0;

  static const rounded = BorderRadius.all(Radius.circular(radius));
  static const shape = RoundedRectangleBorder(borderRadius: rounded);
  static const cardShape = RoundedRectangleBorder(
    borderRadius: rounded,
    side: BorderSide(color: cardBorder),
  );
  static const controlShape = RoundedRectangleBorder(
    borderRadius: rounded,
    side: BorderSide(color: controlBorder),
  );
  static const heading = TextStyle(
    fontFamily: 'HelpySans',
    fontFamilyFallback: ['HelpyThai'],
    color: text,
    fontSize: 20,
    fontWeight: FontWeight.w500,
  );
  static const section = TextStyle(
    fontFamily: 'HelpySans',
    fontFamilyFallback: ['HelpyThai'],
    color: text,
    fontSize: 16,
    fontWeight: FontWeight.w500,
  );
  static const body = TextStyle(
    fontFamily: 'HelpySans',
    fontFamilyFallback: ['HelpyThai'],
    color: text,
    fontSize: 14,
    fontWeight: FontWeight.w400,
  );
  static const button = TextStyle(
    fontFamily: 'HelpySans',
    fontFamilyFallback: ['HelpyThai'],
    fontSize: 14,
    fontWeight: FontWeight.w500,
  );
  static const caption = TextStyle(
    fontFamily: 'HelpySans',
    fontFamilyFallback: ['HelpyThai'],
    fontSize: 12,
    fontWeight: FontWeight.w400,
    color: secondaryText,
  );

  static const colors = ColorScheme.light(
    primary: accent,
    onPrimary: Colors.white,
    primaryContainer: unread,
    onPrimaryContainer: text,
    secondary: accent,
    onSecondary: Colors.white,
    secondaryContainer: unread,
    onSecondaryContainer: text,
    tertiary: accent,
    onTertiary: Colors.white,
    tertiaryContainer: unread,
    onTertiaryContainer: text,
    error: error,
    onError: Colors.white,
    errorContainer: Color(0xFFF4E4DF),
    onErrorContainer: error,
    surface: background,
    onSurface: text,
    onSurfaceVariant: secondaryText,
    surfaceContainerLowest: panel,
    surfaceContainerLow: panel,
    surfaceContainer: panel,
    surfaceContainerHigh: panel,
    surfaceContainerHighest: unread,
    outline: controlBorder,
    outlineVariant: cardBorder,
    surfaceTint: Colors.transparent,
    inverseSurface: text,
    onInverseSurface: panel,
    inversePrimary: unread,
  );

  static const fieldBorder = OutlineInputBorder(
    borderRadius: rounded,
    borderSide: BorderSide(color: controlBorder),
  );

  static ButtonStyle filledIcon() => IconButton.styleFrom(
    backgroundColor: panel,
    foregroundColor: accent,
    disabledBackgroundColor: unread,
    disabledForegroundColor: secondaryText.withValues(alpha: 0.60),
    minimumSize: const Size(touch, touch),
    iconSize: icon,
    padding: const EdgeInsets.all(12),
    shape: shape,
    side: const BorderSide(color: controlBorder),
    tapTargetSize: MaterialTapTargetSize.padded,
  );

  static ThemeData theme() {
    const buttonPadding = EdgeInsets.symmetric(horizontal: 16, vertical: 12);
    const minimum = Size(touch, touch);
    final disabledForeground = secondaryText.withValues(alpha: 0.60);
    final textButton = TextButton.styleFrom(
      foregroundColor: accent,
      disabledForegroundColor: disabledForeground,
      minimumSize: minimum,
      padding: buttonPadding,
      shape: shape,
      textStyle: button,
      tapTargetSize: MaterialTapTargetSize.padded,
    );
    final outlined = OutlinedButton.styleFrom(
      backgroundColor: panel,
      foregroundColor: accent,
      disabledBackgroundColor: unread,
      disabledForegroundColor: disabledForeground,
      minimumSize: minimum,
      padding: buttonPadding,
      shape: shape,
      side: const BorderSide(color: controlBorder),
      textStyle: button,
      tapTargetSize: MaterialTapTargetSize.padded,
    );
    final filled = FilledButton.styleFrom(
      backgroundColor: panel,
      foregroundColor: accent,
      disabledBackgroundColor: unread,
      disabledForegroundColor: disabledForeground,
      minimumSize: minimum,
      padding: buttonPadding,
      shape: shape,
      side: const BorderSide(color: controlBorder),
      textStyle: button,
      tapTargetSize: MaterialTapTargetSize.padded,
      elevation: 0,
    ).copyWith(elevation: const WidgetStatePropertyAll(0.0));
    return ThemeData(
      useMaterial3: true,
      colorScheme: colors,
      fontFamily: 'HelpySans',
      fontFamilyFallback: const ['HelpyThai'],
      scaffoldBackgroundColor: background,
      canvasColor: background,
      shadowColor: Colors.transparent,
      visualDensity: VisualDensity.standard,
      materialTapTargetSize: MaterialTapTargetSize.padded,
      textTheme: const TextTheme(
        displayLarge: heading,
        displayMedium: heading,
        displaySmall: heading,
        headlineLarge: heading,
        headlineMedium: section,
        headlineSmall: section,
        titleLarge: heading,
        titleMedium: section,
        titleSmall: section,
        bodyLarge: body,
        bodyMedium: body,
        bodySmall: caption,
        labelLarge: button,
        labelMedium: caption,
        labelSmall: caption,
      ),
      cardTheme: const CardThemeData(
        color: panel,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        margin: EdgeInsets.only(bottom: gap),
        shape: cardShape,
        clipBehavior: Clip.antiAlias,
      ),
      textButtonTheme: TextButtonThemeData(style: textButton),
      outlinedButtonTheme: OutlinedButtonThemeData(style: outlined),
      filledButtonTheme: FilledButtonThemeData(style: filled),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          elevation: 0,
          shadowColor: Colors.transparent,
          backgroundColor: panel,
          foregroundColor: accent,
          disabledBackgroundColor: unread,
          disabledForegroundColor: disabledForeground,
          minimumSize: minimum,
          padding: buttonPadding,
          shape: shape,
          side: const BorderSide(color: controlBorder),
          textStyle: button,
          tapTargetSize: MaterialTapTargetSize.padded,
        ).copyWith(elevation: const WidgetStatePropertyAll(0.0)),
      ),
      iconTheme: const IconThemeData(color: accent, size: icon),
      iconButtonTheme: IconButtonThemeData(
        style: IconButton.styleFrom(
          foregroundColor: accent,
          disabledForegroundColor: disabledForeground,
          minimumSize: minimum,
          iconSize: icon,
          shape: shape,
          padding: const EdgeInsets.all(12),
          tapTargetSize: MaterialTapTargetSize.padded,
        ),
      ),
      inputDecorationTheme: const InputDecorationThemeData(
        filled: true,
        fillColor: panel,
        border: fieldBorder,
        enabledBorder: fieldBorder,
        disabledBorder: OutlineInputBorder(
          borderRadius: rounded,
          borderSide: BorderSide(color: cardBorder),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: rounded,
          borderSide: BorderSide(color: accent),
        ),
        errorBorder: OutlineInputBorder(
          borderRadius: rounded,
          borderSide: BorderSide(color: error),
        ),
        focusedErrorBorder: OutlineInputBorder(
          borderRadius: rounded,
          borderSide: BorderSide(color: error),
        ),
        contentPadding: EdgeInsets.symmetric(horizontal: 12, vertical: 16),
      ),
      textSelectionTheme: const TextSelectionThemeData(
        cursorColor: accent,
        selectionColor: unread,
        selectionHandleColor: accent,
      ),
      listTileTheme: const ListTileThemeData(
        contentPadding: EdgeInsets.symmetric(horizontal: cardPadding),
        iconColor: accent,
        textColor: text,
        selectedColor: accent,
        selectedTileColor: unread,
        shape: shape,
      ),
      dividerTheme: const DividerThemeData(color: cardBorder, thickness: 1),
      chipTheme: const ChipThemeData(
        backgroundColor: panel,
        selectedColor: unread,
        disabledColor: background,
        side: BorderSide(color: controlBorder),
        shape: shape,
        elevation: 0,
        pressElevation: 0,
        labelStyle: TextStyle(
          fontFamily: 'HelpySans',
          fontFamilyFallback: ['HelpyThai'],
          fontSize: 14,
          fontWeight: FontWeight.w500,
          color: text,
        ),
        secondaryLabelStyle: TextStyle(
          fontFamily: 'HelpySans',
          fontFamilyFallback: ['HelpyThai'],
          fontSize: 14,
          fontWeight: FontWeight.w500,
          color: text,
        ),
        checkmarkColor: accent,
        padding: EdgeInsets.symmetric(horizontal: 8, vertical: 8),
      ),
      checkboxTheme: CheckboxThemeData(
        fillColor: WidgetStateProperty.resolveWith<Color?>((states) {
          if (states.contains(WidgetState.disabled)) {
            return states.contains(WidgetState.selected)
                ? cardBorder
                : Colors.transparent;
          }
          return states.contains(WidgetState.selected)
              ? accent
              : Colors.transparent;
        }),
        checkColor: const WidgetStatePropertyAll(Colors.white),
        side: const BorderSide(color: controlBorder),
      ),
      radioTheme: RadioThemeData(
        fillColor: WidgetStateProperty.resolveWith<Color?>((states) {
          if (states.contains(WidgetState.disabled)) {
            return cardBorder;
          }
          return states.contains(WidgetState.selected) ? accent : controlBorder;
        }),
      ),
      switchTheme: SwitchThemeData(
        thumbColor: WidgetStateProperty.resolveWith<Color?>((states) {
          if (states.contains(WidgetState.disabled)) {
            return cardBorder;
          }
          return states.contains(WidgetState.selected)
              ? Colors.white
              : controlBorder;
        }),
        trackColor: WidgetStateProperty.resolveWith<Color?>((states) {
          if (states.contains(WidgetState.disabled)) {
            return background;
          }
          return states.contains(WidgetState.selected) ? accent : panel;
        }),
        trackOutlineColor: const WidgetStatePropertyAll(controlBorder),
      ),
      expansionTileTheme: const ExpansionTileThemeData(
        iconColor: accent,
        collapsedIconColor: accent,
        textColor: text,
        collapsedTextColor: text,
        shape: shape,
        collapsedShape: shape,
      ),
      dialogTheme: const DialogThemeData(
        backgroundColor: panel,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        shape: cardShape,
        titleTextStyle: section,
        contentTextStyle: body,
      ),
      popupMenuTheme: const PopupMenuThemeData(
        color: panel,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        shape: cardShape,
      ),
      bottomSheetTheme: const BottomSheetThemeData(
        backgroundColor: panel,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        modalElevation: 0,
        shape: shape,
      ),
      snackBarTheme: const SnackBarThemeData(
        backgroundColor: panel,
        contentTextStyle: TextStyle(color: text, fontSize: 14),
        actionTextColor: accent,
        shape: cardShape,
        elevation: 0,
      ),
    );
  }
}
