import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:fpdart/fpdart.dart';

import 'api_transport.dart';
import 'sync/data/api_addressed_refresh_repository.dart';
import 'sync/presentation/addressed_refresh_cubit.dart';
import 'localization/language_cubit.dart';
import 'localization/shared_preferences_language.dart';
import 'localization/language_preference.dart';
import 'shared_dependencies.dart';
import 'storage/android_protected_storage.dart';
import 'workspace/data/protected_workspace_repository.dart';
import 'workspace/presentation/workspace_cubit.dart';
import 'workspace/presentation/workspace_navigation.dart';
import '../features/catalog/data/catalog_api.dart';
import '../features/catalog/presentation/catalog_cubit.dart';
import 'session/data/api_session_repository.dart';
import 'session/domain/session_repository.dart';
import 'session/presentation/session_cubit.dart';
import '../features/address/data/api_address_repository.dart';
import '../features/address/data/address_tile_provider.dart';
import '../features/address/domain/address_repository.dart';
import '../features/address/presentation/address_cubit.dart';
import '../features/address/data/android_location.dart';
import '../features/messaging/data/api_conversation_repository.dart';
import '../features/messaging/domain/conversation_repository.dart';
import '../features/messaging/presentation/conversation_cubit.dart';
import '../features/messaging/presentation/support_cubit.dart';
import '../features/messaging/data/android_photo_picker.dart';
import '../features/activity/data/api_activity_repository.dart';
import '../features/activity/domain/activity_repository.dart';
import '../features/activity/presentation/activity_cubit.dart';
import '../features/notifications/domain/notification_read_repository.dart';
import '../features/notifications/data/api_notification_read_repository.dart';

export 'shared_dependencies.dart' show catalogAsset;

Future<
  ({
    FoundationCatalog catalog,
    LanguageCubit languageCubit,
    CatalogCubit catalogCubit,
    ApiTransport transport,
    NotificationReadRepository notificationReads,
    AddressedRefreshCubit refreshCycle,
    SessionCubit sessionCubit,
    ApiSessionRepository sessionRepository,
    WorkspaceNavigation workspaceNavigation,
    AddressCubit Function() addressCubit,
    ConversationCubit Function() conversationCubit,
    SupportCubit Function() supportCubit,
    ActivityCubit Function() activityCubit,
    ApiActivityRepository activityRepository,
  })
>
configureDependencies() async {
  late final LanguageCubit interfaceLanguage;
  final transport = ApiTransport(
    baseUrl: const String.fromEnvironment('HELPY_API_URL'),
    localTest: const bool.fromEnvironment('HELPY_LOCAL_TEST'),
    interfaceLanguage: () => interfaceLanguage.state.language.name,
  );
  final storage = AndroidProtectedStorage();
  final sessionRepository = ApiSessionRepository(transport, storage);
  final activityRepository = ApiActivityRepository(
    transport,
    sessionRepository,
    storage,
  );
  final refreshCycle = AddressedRefreshCubit(
    ApiAddressedRefreshRepository(transport, sessionRepository),
    sessionRepository,
  );
  final addressRepository = ApiAddressRepository(
    transport,
    sessionRepository,
    storage,
  );
  final conversationRepository = ApiConversationRepository(
    transport,
    sessionRepository,
    storage,
  );
  late final SessionCubit sessionCubit;
  late final AddressCubit Function() addressCubit;
  late final ConversationCubit Function() conversationCubit;
  late final SupportCubit Function() supportCubit;
  late final ActivityCubit Function() activityCubit;
  final shared = await configureSharedDependencies(
    CatalogApi(baseUrl: transport.baseUrl, transport: transport),
    await SharedPreferencesLanguage.open(),
    sessions: sessionRepository,
    synchronizeLanguage: () async {
      if (sessionRepository.current == null) return const Right(unit);
      final epoch = sessionRepository.epoch;
      final result = await transport.synchronizeInterfaceLanguage();
      if (epoch != sessionRepository.epoch) return const Right(unit);
      return result.mapLeft((_) => PreferenceFailure.unavailable);
    },
    registerInfrastructure: (container) {
      container.registerSingleton<ApiTransport>(transport);
      container.registerSingleton<SessionRepository>(sessionRepository);
      container.registerSingleton<AddressRepository>(addressRepository);
      container.registerSingleton<ConversationRepository>(
        conversationRepository,
      );
      container.registerSingleton<ActivityRepository>(activityRepository);
      container.registerFactory<ActivityCubit>(
        () => ActivityCubit(
          container<ActivityRepository>(),
          container<SessionRepository>(),
          refreshCycle: refreshCycle,
        ),
      );
      activityCubit = () => container<ActivityCubit>();
      container.registerSingleton<SessionCubit>(
        SessionCubit(container<SessionRepository>()),
      );
      container.registerFactory<AddressCubit>(
        () => AddressCubit(
          container<AddressRepository>(),
          container<SessionRepository>(),
          location: const AndroidLocation(),
          createTileProvider: AddressTileProvider.new,
        ),
      );
      container.registerFactory<ConversationCubit>(
        () => ConversationCubit(
          container<ConversationRepository>(),
          container<SessionRepository>(),
          picker: container<PhotoPicker>(),
          refreshCycle: refreshCycle,
        ),
      );
      sessionCubit = container<SessionCubit>();
      addressCubit = () => container<AddressCubit>();
      conversationCubit = () => container<ConversationCubit>();
      container.registerSingleton<PhotoPicker>(const AndroidPhotoPicker());
      container.registerFactory<SupportCubit>(
        () => SupportCubit(
          container<ConversationRepository>(),
          container<SessionRepository>(),
          picker: container<PhotoPicker>(),
          refreshCycle: refreshCycle,
        ),
      );
      supportCubit = () => container<SupportCubit>();
    },
  );
  interfaceLanguage = shared.languageCubit;
  return (
    catalog: shared.catalog,
    languageCubit: shared.languageCubit,
    catalogCubit: shared.catalogCubit,
    transport: transport,
    refreshCycle: refreshCycle,
    notificationReads: ApiNotificationReadRepository(
      transport,
      sessionRepository,
    ),
    sessionCubit: sessionCubit,
    sessionRepository: sessionRepository,
    workspaceNavigation: WorkspaceNavigation(
      WorkspaceCubit(
        ProtectedWorkspaceRepository(storage),
        sessionRepository,
        origin: transport.baseUrl,
        localTest: transport.localTest,
      ),
    ),
    addressCubit: addressCubit,
    conversationCubit: conversationCubit,
    supportCubit: supportCubit,
    activityCubit: activityCubit,
    activityRepository: activityRepository,
  );
}
