export 'src/f3_api.g.dart';
export 'src/ui_keys.g.dart';
import 'src/ui_keys.g.dart';

enum Language { th, ru, en }

Language? parseLanguage(Object? value) {
  for (final language in Language.values) {
    if (language.name == value) return language;
  }
  return null;
}

enum TextKey {
  title,
  adminTitle,
  foundation,
  description,
  language,
  preferenceUnavailable,
}

final class FoundationCatalog {
  FoundationCatalog.fromJson(Object? value) {
    if (value case {
      'languages': final Map<String, dynamic> names,
      'messages': final Map<String, dynamic> messages,
    }) {
      for (final language in Language.values) {
        final name = names[language.name];
        final entries = messages[language.name];
        if (name is! String ||
            name.trim().isEmpty ||
            entries is! Map<String, dynamic>) {
          throw const FormatException('Incomplete language catalog');
        }
        _names[language] = name;
        final codes = (value as Map<String, dynamic>)['codes'];
        if (codes is Map<String, dynamic>) {
          for (final entry in codes.entries) {
            final translations = entry.value;
            if (translations is! Map<String, dynamic> ||
                translations[language.name] is! String ||
                (translations[language.name] as String).trim().isEmpty)
              throw const FormatException('Missing code translation');
            _codes[(language, entry.key)] =
                translations[language.name] as String;
          }
        }
        for (final key in TextKey.values) {
          final text = entries[key.name];
          if (text is! String || text.trim().isEmpty) {
            throw const FormatException('Missing localized text');
          }
          _messages[(language, key)] = text;
        }
        final ui = value['ui'];
        if (ui is! Map<String, dynamic> ||
            ui[language.name] is! Map<String, dynamic>) {
          throw const FormatException('Missing UI catalogue');
        }
        final localized = ui[language.name] as Map<String, dynamic>;
        for (final key in UiKey.values) {
          final text = localized[key.name];
          if (text is! String || text.trim().isEmpty)
            throw const FormatException('Missing UI text');
          _ui[(language, key)] = text;
        }
      }
    } else {
      throw const FormatException('Invalid language catalog');
    }
  }

  final _names = <Language, String>{};
  final _messages = <(Language, TextKey), String>{};
  final _ui = <(Language, UiKey), String>{};
  final _codes = <(Language, String), String>{};
  String code(Language language, String value) {
    final identifier = value
            .replaceAll(RegExp('[^a-zA-Z0-9]'), '_')
            .toLowerCase(),
        raw = value.replaceFirst(RegExp('^operation:'), '');
    final found =
        _codes[(language, identifier)] ??
        _codes[(
          language,
          raw.replaceAll(RegExp('[^a-zA-Z0-9]'), '_').toLowerCase(),
        )];
    if (found != null) return found;
    final key = UiKey.values
        .where((key) => key.name == 'event_$raw')
        .firstOrNull;
    return ui(language, key ?? UiKey.systemEvent);
  }

  String ui(Language language, UiKey key) => _ui[(language, key)]!;

  String languageName(Language language) => _names[language]!;
  String text(Language language, TextKey key) => _messages[(language, key)]!;
}

final class HealthResponse {
  const HealthResponse();

  factory HealthResponse.fromJson(Object? value) {
    if (value is Map<String, dynamic> &&
        value.length == 2 &&
        value['status'] == 'ok' &&
        value['contractVersion'] is num &&
        value['contractVersion'] == 1) {
      return const HealthResponse();
    }
    throw const FormatException('Invalid health response');
  }

  Map<String, Object> toJson() => {'status': 'ok', 'contractVersion': 1};
}
