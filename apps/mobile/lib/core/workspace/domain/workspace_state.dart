/// Only routes that can be reconstructed from authorized repositories are
/// durable. Authentication, photo viewers and confirmation dialogs are not.
enum WorkScreen {
  home,
  categories,
  services,
  scenarios,
  form,
  jobs,
  job,
  information,
  roleRules,
  settings,
  workbench,
  support,
  inbox,
  finance,
  preferences,
  dialogs,
  chat,
  jobResource,
  repaymentResource,
  address,
}

String _identifier(Object? value) {
  if (value is! String || value.isEmpty || value.length > 512) {
    throw const FormatException('Invalid workspace identifier');
  }
  return value;
}

Map<String, Object?> _object(Object? value) {
  if (value is! Map<String, Object?>) {
    throw const FormatException('Invalid workspace record');
  }
  return value;
}

List<Object?> _array(Object? value) {
  if (value is! List<Object?>) {
    throw const FormatException('Invalid workspace list');
  }
  return value;
}

double _number(Object? value) {
  if (value is! num || !value.isFinite) {
    throw const FormatException('Invalid workspace number');
  }
  return value.toDouble();
}

String _text(Object? value, int limit) {
  if (value is! String || value.length > limit) {
    throw const FormatException('Invalid workspace text');
  }
  return value;
}

bool _bool(Object? value) {
  if (value is! bool) throw const FormatException('Invalid workspace boolean');
  return value;
}

final class WorkRoute {
  const WorkRoute(this.screen, [this.id]);
  final WorkScreen screen;
  final String? id;
  bool get requiresSession => switch (screen) {
    WorkScreen.roleRules ||
    WorkScreen.support ||
    WorkScreen.inbox ||
    WorkScreen.finance ||
    WorkScreen.preferences ||
    WorkScreen.dialogs ||
    WorkScreen.chat ||
    WorkScreen.jobResource ||
    WorkScreen.repaymentResource => true,
    _ => false,
  };
  bool get requiresId => switch (screen) {
    WorkScreen.services ||
    WorkScreen.scenarios ||
    WorkScreen.form ||
    WorkScreen.job ||
    WorkScreen.chat ||
    WorkScreen.jobResource ||
    WorkScreen.repaymentResource ||
    WorkScreen.address => true,
    _ => false,
  };
  bool get catalogueScreen => screen.index <= WorkScreen.settings.index;
  Map<String, Object?> toJson() => {'screen': screen.name, 'id': id};
  factory WorkRoute.fromJson(Object? source) {
    final value = _object(source);
    final screen = WorkScreen.values
        .where((v) => v.name == value['screen'])
        .firstOrNull;
    if (screen == null) throw const FormatException('Unknown workspace route');
    final id = value['id'] == null ? null : _identifier(value['id']);
    final route = WorkRoute(screen, id);
    if (route.requiresId && id == null ||
        !route.requiresId && screen != WorkScreen.information && id != null) {
      throw const FormatException('Invalid workspace route');
    }
    return route;
  }
}

final class WorkMap {
  const WorkMap({
    required this.latitude,
    required this.longitude,
    required this.zoom,
    required this.query,
    this.selectedLatitude,
    this.selectedLongitude,
    this.publicAddress = '',
    this.building,
    this.locale,
    this.editable = false,
  });
  final double latitude, longitude, zoom;
  final String query, publicAddress;
  final double? selectedLatitude, selectedLongitude;
  final String? building, locale;
  final bool editable;
  Map<String, Object?> toJson() => {
    'latitude': latitude,
    'longitude': longitude,
    'zoom': zoom,
    'query': query,
    'selectedLatitude': selectedLatitude,
    'selectedLongitude': selectedLongitude,
    'publicAddress': publicAddress,
    'building': building,
    'locale': locale,
    'editable': editable,
  };
  factory WorkMap.fromJson(Object? source) {
    final value = _object(source);
    final lat = _number(value['latitude']), lon = _number(value['longitude']);
    final zoom = _number(value['zoom']);
    final slat = value['selectedLatitude'] == null
        ? null
        : _number(value['selectedLatitude']);
    final slon = value['selectedLongitude'] == null
        ? null
        : _number(value['selectedLongitude']);
    final locale = value['locale'];
    if (lat.abs() > 90 ||
        lon.abs() > 180 ||
        zoom < 0 ||
        zoom > 24 ||
        (slat == null) != (slon == null) ||
        (slat?.abs() ?? 0) > 90 ||
        (slon?.abs() ?? 0) > 180 ||
        locale != null && !['ru', 'en', 'th'].contains(locale)) {
      throw const FormatException('Invalid workspace map');
    }
    return WorkMap(
      latitude: lat,
      longitude: lon,
      zoom: zoom,
      query: _text(value['query'], 65536),
      selectedLatitude: slat,
      selectedLongitude: slon,
      publicAddress: _text(value['publicAddress'], 4096),
      building: value['building'] == null
          ? null
          : _text(value['building'], 4096),
      locale: locale is String ? locale : null,
      editable: _bool(value['editable']),
    );
  }
}

final class WorkPreferences {
  WorkPreferences(
    Iterable<String> events,
    Iterable<String> channels,
    this.sound,
  ) : events = Set.unmodifiable(events),
      channels = Set.unmodifiable(channels);
  final Set<String> events, channels;
  final bool sound;
  Map<String, Object?> toJson() => {
    'events': events.toList()..sort(),
    'channels': channels.toList()..sort(),
    'sound': sound,
  };
  factory WorkPreferences.fromJson(Object? source) {
    final value = _object(source);
    return WorkPreferences(
      _array(value['events']).map(_identifier),
      _array(value['channels']).map(_identifier),
      _bool(value['sound']),
    );
  }
}

final class WorkAnchor {
  const WorkAnchor(this.resourceId, this.itemId, this.offset);
  final String resourceId, itemId;
  final double offset;
  Map<String, Object?> toJson() => {
    'resource': resourceId,
    'item': itemId,
    'offset': offset,
  };
  factory WorkAnchor.fromJson(Object? source) {
    final value = _object(source);
    return WorkAnchor(
      _identifier(value['resource']),
      _identifier(value['item']),
      _number(value['offset']),
    );
  }
}

/// User-owned, non-confirmed workspace values; never a cached server record.
final class WorkView {
  const WorkView({
    this.scroll = 0,
    this.dialog,
    this.anchor,
    this.amount = '',
    this.preferences,
    this.unreadOnly = false,
    this.map,
    this.formInputs = const {},
    this.pages = 1,
    this.supportForm,
  });
  final double scroll;
  final String? dialog;
  final WorkAnchor? anchor;
  final String amount;
  final WorkPreferences? preferences;
  final bool unreadOnly;
  final WorkMap? map;
  final Map<String, String> formInputs;
  final int pages;
  final bool? supportForm;
  WorkView copy({
    double? scroll,
    String? dialog,
    bool clearDialog = false,
    WorkAnchor? anchor,
    bool clearAnchor = false,
    String? amount,
    WorkPreferences? preferences,
    bool clearPreferences = false,
    bool? unreadOnly,
    WorkMap? map,
    bool clearMap = false,
    Map<String, String>? formInputs,
    int? pages,
    bool? supportForm,
  }) => WorkView(
    scroll: scroll ?? this.scroll,
    dialog: clearDialog ? null : dialog ?? this.dialog,
    anchor: clearAnchor ? null : anchor ?? this.anchor,
    amount: amount ?? this.amount,
    preferences: clearPreferences ? null : preferences ?? this.preferences,
    unreadOnly: unreadOnly ?? this.unreadOnly,
    map: clearMap ? null : map ?? this.map,
    formInputs: formInputs ?? this.formInputs,
    pages: pages ?? this.pages,
    supportForm: supportForm ?? this.supportForm,
  );
  Map<String, Object?> toJson() => {
    'scroll': scroll,
    'dialog': dialog,
    'anchor': anchor?.toJson(),
    'amount': amount,
    'preferences': preferences?.toJson(),
    'unreadOnly': unreadOnly,
    'map': map?.toJson(),
    'formInputs': formInputs,
    'pages': pages,
    'supportForm': supportForm,
  };
  factory WorkView.fromJson(Object? source) {
    final value = _object(source);
    final scroll = _number(value['scroll']);
    final pages = value['pages'];
    if (pages is! int || pages < 1 || pages > 128) {
      throw const FormatException('Invalid workspace page count');
    }
    if (scroll < 0) throw const FormatException('Invalid workspace scroll');
    return WorkView(
      scroll: scroll,
      pages: pages,
      supportForm: value['supportForm'] == null
          ? null
          : _bool(value['supportForm']),
      dialog: value['dialog'] == null ? null : _identifier(value['dialog']),
      anchor: value['anchor'] == null
          ? null
          : WorkAnchor.fromJson(value['anchor']),
      amount: _text(value['amount'], 65536),
      preferences: value['preferences'] == null
          ? null
          : WorkPreferences.fromJson(value['preferences']),
      unreadOnly: _bool(value['unreadOnly']),
      map: value['map'] == null ? null : WorkMap.fromJson(value['map']),
      formInputs: {
        for (final entry in _object(value['formInputs']).entries)
          _text(entry.key, 4096): _text(entry.value, 65536),
      },
    );
  }
}

final class WorkPage {
  const WorkPage(this.route, [this.view = const WorkView()]);
  final WorkRoute route;
  final WorkView view;
  Map<String, Object?> toJson() => {
    'route': route.toJson(),
    'view': view.toJson(),
  };
  factory WorkPage.fromJson(Object? source) {
    final value = _object(source);
    return WorkPage(
      WorkRoute.fromJson(value['route']),
      WorkView.fromJson(value['view']),
    );
  }
}

Map<String, Object> _answers(Object? source) {
  final result = <String, Object>{};
  for (final entry in _object(source).entries) {
    final value = entry.value;
    if (value is String) {
      result[_identifier(entry.key)] = value;
    } else if (value is bool) {
      result[_identifier(entry.key)] = value;
    } else if (value is int) {
      result[_identifier(entry.key)] = value;
    } else if (value is List<Object?> &&
        value.length == 3 &&
        value.every((item) => item is num && item.isFinite)) {
      result[_identifier(entry.key)] = value.cast<num>().toList(
        growable: false,
      );
    } else {
      throw const FormatException('Invalid catalogue answer');
    }
  }
  return result;
}

final class WorkForm {
  const WorkForm({
    required this.scenario,
    required this.entity,
    required this.category,
    required this.form,
    required this.answers,
    required this.tables,
  });
  final String scenario, entity, category, form;
  final Map<String, Object> answers;
  final Map<String, List<Map<String, Object>>> tables;
  Map<String, Object?> toJson() => {
    'scenario': scenario,
    'entity': entity,
    'category': category,
    'form': form,
    'answers': answers,
    'tables': tables,
  };
  factory WorkForm.fromJson(Object? source) {
    final value = _object(source);
    return WorkForm(
      scenario: _identifier(value['scenario']),
      entity: _identifier(value['entity']),
      category: _identifier(value['category']),
      form: _identifier(value['form']),
      answers: _answers(value['answers']),
      tables: {
        for (final entry in _object(value['tables']).entries)
          _identifier(entry.key): _array(entry.value)
              .map(_answers)
              .toList(growable: false),
      },
    );
  }
}

final class WorkCatalogue {
  const WorkCatalogue({
    this.catalogue,
    this.selected,
    this.professional = false,
    this.forms = const [],
  });
  final String? catalogue, selected;
  final bool professional;
  final List<WorkForm> forms;
  Map<String, Object?> toJson() => {
    'catalogue': catalogue,
    'selected': selected,
    'professional': professional,
    'forms': forms.map((form) => form.toJson()).toList(),
  };
  factory WorkCatalogue.fromJson(Object? source) {
    final value = _object(source);
    return WorkCatalogue(
      catalogue: value['catalogue'] == null
          ? null
          : _identifier(value['catalogue']),
      selected: value['selected'] == null
          ? null
          : _identifier(value['selected']),
      professional: _bool(value['professional']),
      forms: _array(value['forms'])
          .map(WorkForm.fromJson)
          .toList(growable: false),
    );
  }
}

final class WorkspaceSnapshot {
  const WorkspaceSnapshot({
    this.pages = const [WorkPage(WorkRoute(WorkScreen.home))],
    this.catalogue = const WorkCatalogue(),
  });
  final List<WorkPage> pages;
  final WorkCatalogue catalogue;
  Map<String, Object?> toJson() => {
    'pages': pages.map((p) => p.toJson()).toList(),
    'catalogue': catalogue.toJson(),
  };
  factory WorkspaceSnapshot.fromJson(Object? source) {
    final value = _object(source);
    final pages = _array(value['pages'])
        .map(WorkPage.fromJson)
        .toList(growable: false);
    if (pages.isEmpty ||
        pages.length > 64 ||
        pages.first.route.screen != WorkScreen.home ||
        pages.skip(1).any((page) => page.route.screen == WorkScreen.home)) {
      throw const FormatException('Invalid workspace stack');
    }
    return WorkspaceSnapshot(
      pages: pages,
      catalogue: WorkCatalogue.fromJson(value['catalogue']),
    );
  }
}

abstract interface class WorkspaceRepository {
  Future<WorkspaceSnapshot?> read(String scope);
  Future<void> write(String scope, WorkspaceSnapshot snapshot);
}
