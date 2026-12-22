import 'dart:convert';
import 'dart:typed_data';

import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;

import '../../../core/api_transport.dart';
import '../../../core/new_operation_id.dart';
import '../../../core/session/domain/session_repository.dart';
import '../../../core/storage/protected_storage.dart';
import '../domain/conversation_repository.dart';
import 'photo_upload_journal.dart';

final class ApiConversationRepository
    implements ConversationRepository, SupportPolicyReader {
  ApiConversationRepository(this.api, this.sessions, this.storage);
  final ApiTransport api;
  final SessionRepository sessions;
  final ProtectedStorage storage;
  final _saving = <String>{};
  final _translating = <String, Future<Either<ConversationFailure, String>>>{};

  ConversationFailure failure(TransportFailure value) => value.outcomeUnknown
      ? ConversationFailure.unknownOutcome
      : switch (value.kind) {
          TransportFailureKind.denied => ConversationFailure.denied,
          TransportFailureKind.network => ConversationFailure.network,
          TransportFailureKind.timeout => ConversationFailure.timeout,
          TransportFailureKind.invalid => ConversationFailure.invalid,
          _ => switch (value.code) {
            wire.ApiErrorCode.TextRejected => ConversationFailure.textRejected,
            wire.ApiErrorCode.ChatClosed => ConversationFailure.closed,
            wire.ApiErrorCode.InvalidPhoto => ConversationFailure.invalidPhoto,
            wire.ApiErrorCode.TranslationPending =>
              ConversationFailure.translationPending,
            wire.ApiErrorCode.Conflict ||
            wire.ApiErrorCode.StaleRevision => ConversationFailure.conflict,
            _ => ConversationFailure.unavailable,
          },
        };
  bool current(int epoch) =>
      sessions.current != null && epoch == sessions.epoch;
  String key(String chatId) =>
      'conversation:${jsonEncode([api.baseUrl, sessions.current?.userId, sessions.current?.role.name, chatId])}';
  DialogSummary summary(wire.DialogProjection value) => DialogSummary(
    id: value.id,
    support: value.context == 'support',
    mode: ConversationMode.values.byName(value.mode),
    canSend: value.canSend,
    canPhoto: value.canPhoto,
    canClose: value.canClose,
    canTerminate: value.canTerminate,
    basis: switch (value.basis) {
      'contact' => SupportBasis.contact,
      'repayment' => SupportBasis.repayment,
      'resolution' => SupportBasis.resolution,
      _ => null,
    },
    basisId: value.basisId,
    deadlineKind: switch (value.deadlineKind) {
      'publication' => ConversationDeadlineKind.publication,
      'reservation' => ConversationDeadlineKind.reservation,
      _ => null,
    },
    jobId: value.jobId,
    masterId: value.masterId,
    deadline: value.deadline,
    publishedAt: value.publishedAt,
    publicationProtected: value.publicationProtected ?? false,
    closedByExpiry: value.closedByExpiry ?? false,
    reminderAt: value.reminderAt,
    originalLanguage: value.languageNotice?.language,
    counterpartId: value.counterpartId,
    counterpartName: value.counterpartName,
    jobLabels: {
      for (final label in value.jobLabels ?? <wire.LocalizedJobLabel>[])
        label.locale: label.text,
    },
    lastMessageAt: value.lastMessageAt,
    actionDeadlines:
        value.actionDeadlines
            ?.map((value) => (kind: value.kind, at: value.at))
            .toList(growable: false) ??
        const [],
  );
  ContactRequest contact(wire.SupportRequestView request) => ContactRequest(
    id: request.id,
    reason: request.reason,
    photoIds: List.unmodifiable(request.photoIds),
    status: SupportRequestStatus.values.byName(request.status),
    chatId: request.chatId,
    createdAt: request.createdAt,
    chatMode: request.chatMode == null
        ? null
        : ConversationMode.values.byName(request.chatMode!),
    originalLanguage: request.originalLanguage,
  );

  String supportKey() =>
      'support:${jsonEncode([api.baseUrl, sessions.current?.userId, sessions.current?.role.name])}';
  PhotoUploadJournal supportUpload() =>
      PhotoUploadJournal(storage, '${supportKey()}:upload');

  ({
    String reason,
    List<String> photoIds,
    String? setId,
    wire.CommandEnvelope? command,
    String? confirmedOperation,
    bool legacy,
  })
  supportCheckpoint(String? stored) {
    if (stored == null) {
      return (
        reason: '',
        photoIds: const [],
        setId: null,
        command: null,
        confirmedOperation: null,
        legacy: false,
      );
    }
    final value = jsonDecode(stored);
    if (value is! Map<String, Object?> ||
        !(value['version'] == 1 && value.length == 5 ||
            value['version'] == 2 &&
                value.length == 6 &&
                value.containsKey('confirmedOperation') &&
                (value['confirmedOperation'] == null ||
                    value['confirmedOperation'] is String)) ||
        value['reason'] is! String ||
        value['photoIds'] is! List<Object?> ||
        !(value['photoIds']! as List<Object?>).every(
          (id) => id is String && id.trim().isNotEmpty,
        ) ||
        !value.containsKey('setId') ||
        value['setId'] != null && value['setId'] is! String ||
        !value.containsKey('command')) {
      throw const FormatException('Invalid support checkpoint');
    }
    final ids = (value['photoIds']! as List<Object?>).cast<String>(),
        setId = value['setId'] as String?,
        command = value['command'] == null
            ? null
            : wire.CommandEnvelope.fromJson(value['command']);
    if (ids.toSet().length != ids.length ||
        ids.isNotEmpty && setId == null ||
        command != null &&
            command.command is! wire.RequestSupportCommand &&
            command.command is! wire.WithdrawSupportRequestCommand &&
            command.command is! wire.PrepareSupportAttachmentsCommand &&
            command.command is! wire.CancelSupportAttachmentsCommand) {
      throw const FormatException('Invalid support intent');
    }
    return (
      reason: value['reason']! as String,
      photoIds: List.unmodifiable(ids),
      setId: setId,
      command: command,
      confirmedOperation: value['confirmedOperation'] as String?,
      legacy: value['version'] == 1,
    );
  }

  String encodeSupport(
    String reason,
    List<String> photoIds,
    String? setId,
    wire.CommandEnvelope? command, {
    String? confirmedOperation,
  }) => jsonEncode({
    'version': 2,
    'reason': reason,
    'photoIds': photoIds,
    'setId': setId,
    'command': command?.toJson(),
    'confirmedOperation': confirmedOperation,
  });

  Future<Either<ConversationFailure, wire.ConfigurationQueryView>>
  _supportConfiguration(int epoch) async {
    final result = await api.query(const wire.ConfigurationQuery());
    if (!current(epoch)) return const Left(ConversationFailure.denied);
    return result.fold((error) => Left(failure(error)), (value) {
      if (value is! wire.ConfigurationQueryView ||
          value.supportRequestPhotoLimit <= 0) {
        return const Left(ConversationFailure.invalid);
      }
      return Right(value);
    });
  }

  @override
  Future<Either<ConversationFailure, String>> supportPolicyVersion() async {
    if (sessions.current == null) return const Left(ConversationFailure.denied);
    return (await _supportConfiguration(sessions.epoch))
        .map((policy) => policy.version);
  }

  @override
  Future<Either<ConversationFailure, SupportDesk>> support() async {
    if (sessions.current == null) return const Left(ConversationFailure.denied);
    final epoch = sessions.epoch, slot = supportKey();
    try {
      final draft = supportCheckpoint(await storage.read(slot));
      final confirmedOperation = draft.legacy
          ? await storage.read('$slot:confirmed')
          : draft.confirmedOperation;
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      final pendingUpload = await supportUpload().pending();
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      final config = await _supportConfiguration(epoch);
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      final configuration = config.getRight().toNullable();
      if (configuration == null) return Left(config.getLeft().toNullable()!);
      final listed = await api.query(const wire.SupportRequestsQuery());
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      if (listed.isLeft()) {
        final error = failure(listed.getLeft().toNullable()!);
        if (error == ConversationFailure.denied) {
          await storage.remove(slot);
          if (!current(epoch)) return const Left(ConversationFailure.denied);
          await storage.remove('$slot:confirmed');
          if (!current(epoch)) return const Left(ConversationFailure.denied);
          await supportUpload().clear();
        }
        return Left(error);
      }
      final chats = await dialogs();
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      if (chats.isLeft()) return Left(chats.getLeft().toNullable()!);
      final activeChats = chats
          .getRight()
          .toNullable()!
          .where(
            (chat) => chat.support && chat.mode == ConversationMode.support,
          )
          .toList(growable: false);
      return listed.mapLeft(failure).flatMap((value) {
        if (value is! wire.SupportRequestsQueryView ||
            value.requests.any(
              (request) =>
                  request.userId != sessions.current!.userId ||
                  request.userRole != sessions.current!.role.name,
            )) {
          return const Left(ConversationFailure.invalid);
        }
        return Right(
          SupportDesk(
            requests: value.requests.map(contact).toList(growable: false),
            activeChats: activeChats,
            photoLimit: configuration.supportRequestPhotoLimit,
            policyVersion: configuration.version,
            reason: draft.reason,
            photoIds: draft.photoIds,
            attachmentSetId: draft.setId,
            pendingOperation: draft.command?.operationId,
            confirmedOperation: confirmedOperation,
            pendingAction: switch (draft.command?.command) {
              wire.RequestSupportCommand() => SupportAction.submit,
              wire.WithdrawSupportRequestCommand() => SupportAction.withdraw,
              wire.PrepareSupportAttachmentsCommand() =>
                SupportAction.prepareAttachments,
              wire.CancelSupportAttachmentsCommand() => SupportAction.cancel,
              _ => null,
            },
            pendingUpload: pendingUpload,
          ),
        );
      });
    } on ProtectedStorageException {
      return const Left(ConversationFailure.storage);
    } on FormatException {
      return const Left(ConversationFailure.invalid);
    }
  }

  @override
  Future<Either<ConversationFailure, Unit>> checkpointSupport(
    String reason,
  ) async {
    if (sessions.current == null) return const Left(ConversationFailure.denied);
    final epoch = sessions.epoch, slot = supportKey();
    if (_saving.contains(slot)) return const Right(unit);
    try {
      final draft = supportCheckpoint(await storage.read(slot));
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      if (_saving.contains(slot) || draft.command != null) {
        return const Right(unit);
      }
      await storage.write(
        slot,
        encodeSupport(reason, draft.photoIds, draft.setId, null),
      );
      return current(epoch)
          ? const Right(unit)
          : const Left(ConversationFailure.denied);
    } on ProtectedStorageException {
      return const Left(ConversationFailure.storage);
    } on FormatException {
      return const Left(ConversationFailure.invalid);
    }
  }

  @override
  Future<Either<ConversationFailure, SupportDesk>> applySupport(
    SupportAction action, {
    String reason = '',
    String? requestId,
    void Function(String operationId)? onPrepared,
  }) async {
    if (sessions.current == null) return const Left(ConversationFailure.denied);
    final epoch = sessions.epoch, slot = supportKey();
    if (!_saving.add(slot)) return const Left(ConversationFailure.conflict);
    var sent = false;
    try {
      final loaded = await support();
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      if (loaded.isLeft()) return Left(loaded.getLeft().toNullable()!);
      final desk = loaded.getRight().toNullable()!,
          draft = supportCheckpoint(await storage.read(slot));
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      if (desk.pendingUpload &&
          action != SupportAction.cancel &&
          draft.command is! wire.CancelSupportAttachmentsCommand) {
        return const Left(ConversationFailure.conflict);
      }
      var envelope = draft.command;
      if (action == SupportAction.retry) {
        if (envelope == null) return const Left(ConversationFailure.conflict);
        onPrepared?.call(envelope.operationId);
      } else {
        if (envelope != null) return const Left(ConversationFailure.conflict);
        wire.ApiCommand command;
        switch (action) {
          case SupportAction.submit:
            if (!desk.canRequest) {
              return const Left(ConversationFailure.conflict);
            }
            if (reason.trim().isEmpty) {
              return const Left(ConversationFailure.invalid);
            }
            command = wire.RequestSupportCommand(
              id: newOperationId(),
              reason: reason,
              photoIds: draft.photoIds,
              attachmentSetId: draft.setId,
            );
          case SupportAction.withdraw:
            if (requestId == null ||
                !desk.requests.any((request) => request.id == requestId)) {
              return const Left(ConversationFailure.denied);
            }
            command = wire.WithdrawSupportRequestCommand(requestId: requestId);
          case SupportAction.cancel:
            if (draft.setId == null) {
              await storage.remove(slot);
              return current(epoch)
                  ? await support()
                  : const Left(ConversationFailure.denied);
            }
            command = wire.CancelSupportAttachmentsCommand(setId: draft.setId!);
          case SupportAction.prepareAttachments:
            if (draft.setId != null) return Right(desk);
            command = wire.PrepareSupportAttachmentsCommand(
              id: newOperationId(),
            );
          case SupportAction.retry:
            return const Left(ConversationFailure.conflict);
        }
        envelope = wire.CommandEnvelope.fromJson(
          wire.CommandEnvelope(
            operationId: newOperationId(),
            command: command,
          ).toJson(),
        );
        onPrepared?.call(envelope.operationId);
        await storage.write(
          slot,
          encodeSupport(
            action == SupportAction.submit ? reason : draft.reason,
            draft.photoIds,
            draft.setId,
            envelope,
          ),
        );
        if (!current(epoch)) return const Left(ConversationFailure.denied);
      }
      sent = true;
      final result = await api.command(envelope);
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      if (result.isLeft()) {
        final error = failure(result.getLeft().toNullable()!);
        if (![
          ConversationFailure.unknownOutcome,
          ConversationFailure.network,
          ConversationFailure.timeout,
        ].contains(error)) {
          await storage.write(
            slot,
            encodeSupport(
              envelope.command is wire.RequestSupportCommand
                  ? (envelope.command as wire.RequestSupportCommand).reason
                  : draft.reason,
              draft.photoIds,
              draft.setId,
              null,
            ),
          );
        }
        return Left(error);
      }
      final confirmed = await support();
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      final record = confirmed.getRight().toNullable();
      if (record == null) return const Left(ConversationFailure.unknownOutcome);
      if (envelope.command case wire.RequestSupportCommand(
        :final id,
        :final reason,
      )) {
        if (!record.requests.any(
          (request) => request.id == id && request.reason == reason,
        )) {
          return const Left(ConversationFailure.unknownOutcome);
        }
      }
      if (envelope.command case wire.WithdrawSupportRequestCommand(
        :final requestId,
      )) {
        if (!record.requests.any(
          (request) =>
              request.id == requestId &&
              request.status == SupportRequestStatus.withdrawn,
        )) {
          return const Left(ConversationFailure.unknownOutcome);
        }
      }
      final withdrawn = envelope.command is wire.WithdrawSupportRequestCommand;
      if (envelope.command case wire.PrepareSupportAttachmentsCommand(
        :final id,
      )) {
        final confirmed = await api.query(
          wire.SupportAttachmentSetQuery(setId: id),
        );
        if (!current(epoch)) return const Left(ConversationFailure.denied);
        final value = confirmed.getRight().toNullable();
        if (value is! wire.SupportAttachmentSetQueryView ||
            value.set.id != id ||
            value.set.status != 'open' ||
            value.set.userId != sessions.current!.userId ||
            value.set.userRole != sessions.current!.role.name) {
          return const Left(ConversationFailure.unknownOutcome);
        }
        await storage.write(
          slot,
          encodeSupport(
            draft.reason,
            draft.photoIds,
            id,
            null,
            confirmedOperation: envelope.operationId,
          ),
        );
        if (!current(epoch)) return const Left(ConversationFailure.denied);
        final prepared = await support();
        return prepared.isLeft()
            ? const Left(ConversationFailure.unknownOutcome)
            : prepared;
      }
      if (envelope.command is wire.CancelSupportAttachmentsCommand) {
        final cancelled = await api.query(
          wire.SupportAttachmentSetQuery(
            setId: (envelope.command as wire.CancelSupportAttachmentsCommand)
                .setId,
          ),
        );
        if (!current(epoch)) return const Left(ConversationFailure.denied);
        final set = cancelled.getRight().toNullable();
        if (set is! wire.SupportAttachmentSetQueryView ||
            set.set.status != 'cancelled') {
          return const Left(ConversationFailure.unknownOutcome);
        }
        await supportUpload().clear();
      }
      await storage.write(
        slot,
        encodeSupport(
          withdrawn ? draft.reason : '',
          withdrawn ? draft.photoIds : const [],
          withdrawn ? draft.setId : null,
          null,
          confirmedOperation: envelope.operationId,
        ),
      );
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      return Right(
        SupportDesk(
          requests: record.requests,
          activeChats: record.activeChats,
          photoLimit: record.photoLimit,
          policyVersion: record.policyVersion,
          reason: withdrawn ? draft.reason : '',
          photoIds: withdrawn ? draft.photoIds : const [],
          attachmentSetId: withdrawn ? draft.setId : null,
          pendingUpload: withdrawn && record.pendingUpload,
          confirmedOperation: envelope.operationId,
        ),
      );
    } on ProtectedStorageException {
      return Left(
        sent ? ConversationFailure.unknownOutcome : ConversationFailure.storage,
      );
    } on FormatException {
      return const Left(ConversationFailure.invalid);
    } finally {
      _saving.remove(slot);
    }
  }

  @override
  Future<Either<ConversationFailure, SupportDesk>> attachSupportPhoto(
    SelectedPhoto? source,
  ) async {
    if (sessions.current == null) return const Left(ConversationFailure.denied);
    final epoch = sessions.epoch,
        slot = supportKey(),
        journal = supportUpload();
    if (!_saving.add(slot)) return const Left(ConversationFailure.conflict);
    var sent = false;
    try {
      final draft = supportCheckpoint(await storage.read(slot));
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      if (draft.command != null || draft.setId == null) {
        return const Left(ConversationFailure.conflict);
      }
      final checked = await api.query(
        wire.SupportAttachmentSetQuery(setId: draft.setId!),
      );
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      if (checked.isLeft()) {
        return Left(failure(checked.getLeft().toNullable()!));
      }
      final set = checked.getRight().toNullable();
      if (set is! wire.SupportAttachmentSetQueryView ||
          set.set.status != 'open' ||
          set.set.userId != sessions.current!.userId ||
          set.set.userRole != sessions.current!.role.name) {
        return const Left(ConversationFailure.denied);
      }
      final upload = source == null
          ? await journal.read()
          : await journal.start(draft.setId!, source);
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      if (upload.referenceId != draft.setId) {
        return const Left(ConversationFailure.invalid);
      }
      if (upload.bytes != null) {
        sent = true;
        final stored = await api.uploadPhoto(
          upload.id,
          upload.operationId,
          wire.PhotoReferenceView(
            kind: 'support_draft',
            id: upload.referenceId,
          ),
          upload.mime,
          upload.bytes!,
        );
        if (!current(epoch)) return const Left(ConversationFailure.denied);
        if (stored.isLeft()) {
          return Left(failure(stored.getLeft().toNullable()!));
        }
      }
      final ids = [...draft.photoIds];
      if (!ids.contains(upload.id)) ids.add(upload.id);
      await storage.write(
        slot,
        encodeSupport(draft.reason, ids, draft.setId, null),
      );
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      await journal.confirm();
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      await journal.clear();
      return current(epoch)
          ? await support()
          : const Left(ConversationFailure.denied);
    } on ProtectedStorageException {
      return Left(
        sent ? ConversationFailure.unknownOutcome : ConversationFailure.storage,
      );
    } on FormatException {
      return const Left(ConversationFailure.invalidPhoto);
    } finally {
      _saving.remove(slot);
    }
  }

  @override
  Future<Either<ConversationFailure, SupportDesk>> removeSupportPhoto(
    String photoId,
  ) async {
    if (sessions.current == null) return const Left(ConversationFailure.denied);
    final epoch = sessions.epoch,
        slot = supportKey(),
        journal = supportUpload();
    if (!_saving.add(slot)) return const Left(ConversationFailure.conflict);
    try {
      final draft = supportCheckpoint(await storage.read(slot)),
          pending = await journal.pending();
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      if (draft.command != null || pending) {
        return const Left(ConversationFailure.conflict);
      }
      await storage.write(
        slot,
        encodeSupport(
          draft.reason,
          draft.photoIds.where((id) => id != photoId).toList(),
          draft.setId,
          null,
        ),
      );
      return current(epoch)
          ? await support()
          : const Left(ConversationFailure.denied);
    } on ProtectedStorageException {
      return const Left(ConversationFailure.storage);
    } on FormatException {
      return const Left(ConversationFailure.invalid);
    } finally {
      _saving.remove(slot);
    }
  }

  @override
  Future<Either<ConversationFailure, List<DialogSummary>>> dialogs() async {
    if (sessions.current == null) return const Left(ConversationFailure.denied);
    final epoch = sessions.epoch,
        result = await api.query(const wire.DialogsQuery());
    if (!current(epoch)) return const Left(ConversationFailure.denied);
    return result
        .mapLeft(failure)
        .flatMap(
          (value) => value is wire.DialogsQueryView
              ? Right(value.dialogs.map(summary).toList(growable: false))
              : const Left(ConversationFailure.invalid),
        );
  }

  ({
    String text,
    List<String> photoIds,
    wire.CommandEnvelope? command,
    String? confirmedOperation,
    bool legacy,
  })
  decode(String? stored) {
    if (stored == null) {
      return (
        text: '',
        photoIds: const [],
        command: null,
        confirmedOperation: null,
        legacy: false,
      );
    }
    final value = jsonDecode(stored);
    if (value is! Map<String, Object?> ||
        !(value['version'] == 1 && value.length == 3 ||
            (value['version'] == 2 && value.length == 4 ||
                    value['version'] == 3 &&
                        value.length == 5 &&
                        value.containsKey('confirmedOperation') &&
                        (value['confirmedOperation'] == null ||
                            value['confirmedOperation'] is String)) &&
                value['photoIds'] is List<Object?> &&
                (value['photoIds']! as List<Object?>).every(
                  (id) => id is String && id.trim().isNotEmpty,
                )) ||
        value['text'] is! String ||
        !value.containsKey('command')) {
      throw const FormatException('Invalid conversation checkpoint');
    }
    return (
      text: value['text']! as String,
      photoIds: value['version'] == 1
          ? const []
          : List<String>.unmodifiable(
              (value['photoIds']! as List<Object?>).cast<String>(),
            ),
      command: value['command'] == null
          ? null
          : wire.CommandEnvelope.fromJson(value['command']),
      confirmedOperation: value['confirmedOperation'] as String?,
      legacy: value['version'] != 3,
    );
  }

  String encode(
    String text,
    wire.CommandEnvelope? command, {
    List<String> photoIds = const [],
    String? confirmedOperation,
  }) => jsonEncode({
    'version': 3,
    'text': text,
    'photoIds': photoIds,
    'command': command?.toJson(),
    'confirmedOperation': confirmedOperation,
  });
  PhotoUploadJournal chatUpload(String chatId) =>
      PhotoUploadJournal(storage, '${key(chatId)}:upload');
  bool belongs(wire.CommandEnvelope envelope, DialogSummary dialog) =>
      switch (envelope.command) {
        wire.MessageCommand(:final chatId, :final sender) =>
          chatId == dialog.id && sender == 'user',
        wire.CloseSupportCommand(:final chatId) =>
          chatId == dialog.id && dialog.support,
        wire.TerminateNegotiationCommand(:final jobId, :final masterId) =>
          !dialog.support &&
              jobId == dialog.jobId &&
              masterId == dialog.masterId,
        _ => false,
      };

  @override
  ConversationReadCycle readCycle(String? chatId) {
    final listed = dialogs();
    return ConversationReadCycle(
      dialogs: listed,
      selected: chatId == null ? null : _read(chatId, listed: listed),
    );
  }

  @override
  Future<Either<ConversationFailure, Conversation>> read(String chatId) =>
      _read(chatId);

  Future<Either<ConversationFailure, Conversation>> _read(
    String chatId, {
    Future<Either<ConversationFailure, List<DialogSummary>>>? listed,
  }) async {
    if (sessions.current == null) return const Left(ConversationFailure.denied);
    final epoch = sessions.epoch,
        slot = key(chatId),
        journal = chatUpload(chatId);
    try {
      final draft = decode(await storage.read(slot));
      final confirmedOperation = draft.legacy
          ? await storage.read('$slot:confirmed')
          : draft.confirmedOperation;
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      final pendingUpload = await journal.pending();
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      var admission = await (listed ?? dialogs());
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      // D04: a transient collection failure must not block an independently
      // admitted history read. Retry only on that failure, never on a normal
      // response or a denial. No cached admission is used.
      if (listed != null &&
          admission.isLeft() &&
          admission.getLeft().toNullable() != ConversationFailure.denied) {
        admission = await dialogs();
        if (!current(epoch)) return const Left(ConversationFailure.denied);
      }
      if (admission.isLeft()) return Left(admission.getLeft().toNullable()!);
      final matches = admission
          .getRight()
          .toNullable()!
          .where((value) => value.id == chatId)
          .toList();
      if (matches.length != 1) {
        await forget(chatId);
        return const Left(ConversationFailure.denied);
      }
      final dialog = matches.single;
      ContactRequest? contactRequest;
      if (dialog.basis == SupportBasis.contact && dialog.basisId != null) {
        final result = await api.query(const wire.SupportRequestsQuery());
        if (!current(epoch)) return const Left(ConversationFailure.denied);
        if (result.isLeft()) {
          return Left(failure(result.getLeft().toNullable()!));
        }
        final requests = result.getRight().toNullable();
        if (requests is! wire.SupportRequestsQueryView) {
          return const Left(ConversationFailure.invalid);
        }
        final source = requests.requests
            .where(
              (request) =>
                  request.id == dialog.basisId && request.chatId == dialog.id,
            )
            .firstOrNull;
        if (source != null) contactRequest = contact(source);
      }
      if (draft.command != null && !belongs(draft.command!, dialog)) {
        return const Left(ConversationFailure.invalid);
      }
      var jobPhotoIds = const <String>[];
      var jobPhotosDenied = false;
      if (!dialog.support && dialog.jobId != null) {
        final source = await api.query(wire.JobQuery(jobId: dialog.jobId!));
        if (!current(epoch)) return const Left(ConversationFailure.denied);
        if (source.isLeft()) {
          final error = failure(source.getLeft().toNullable()!);
          if (error != ConversationFailure.denied) return Left(error);
          jobPhotosDenied = true;
        } else {
          final value = source.getRight().toNullable();
          if (value is! wire.JobQueryView || value.job.id != dialog.jobId) {
            return const Left(ConversationFailure.invalid);
          }
          jobPhotoIds = List.unmodifiable(
            value.job.items
                .expand((item) => item.photos.values.expand((ids) => ids))
                .toSet(),
          );
        }
      }
      final loaded = await api.query(wire.ChatHistoryQuery(chatId: chatId));
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      if (loaded.isLeft()) {
        final error = failure(loaded.getLeft().toNullable()!);
        if (error == ConversationFailure.denied) await forget(chatId);
        return Left(error);
      }
      return loaded.mapLeft(failure).flatMap((value) {
        if (value is! wire.ChatHistoryQueryView ||
            value.messages.any((message) => message.chatId != chatId)) {
          return const Left(ConversationFailure.invalid);
        }
        return Right(
          Conversation(
            dialog: dialog,
            contactRequest: contactRequest,
            jobPhotoIds: jobPhotoIds,
            jobPhotosDenied: jobPhotosDenied,
            draft: draft.text,
            pendingOperation: draft.command?.operationId,
            confirmedOperation: confirmedOperation,
            pendingAction: switch (draft.command?.command) {
              wire.MessageCommand() => ConversationAction.send,
              wire.CloseSupportCommand() => ConversationAction.closeSupport,
              wire.TerminateNegotiationCommand() =>
                ConversationAction.terminateNegotiation,
              _ => null,
            },
            draftPhotoIds: draft.photoIds,
            pendingUpload: pendingUpload,
            messages: value.messages
                .map(
                  (message) => ConversationMessage(
                    id: message.id,
                    original: message.original,
                    originalLanguage: message.originalLanguage,
                    photoIds: List.unmodifiable(message.photoIds),
                    at: message.at,
                    fromHelpy: message.sender == 'helpy',
                    mine:
                        message.sender == 'user' &&
                        message.authorId == sessions.current!.userId,
                  ),
                )
                .toList(growable: false),
          ),
        );
      });
    } on ProtectedStorageException {
      return const Left(ConversationFailure.storage);
    } on FormatException {
      return const Left(ConversationFailure.invalid);
    }
  }

  @override
  Future<Either<ConversationFailure, Unit>> checkpoint(
    String chatId,
    String text,
  ) async {
    if (sessions.current == null) return const Left(ConversationFailure.denied);
    final epoch = sessions.epoch, slot = key(chatId);
    if (_saving.contains(slot)) return const Right(unit);
    try {
      final previous = decode(await storage.read(slot));
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      if (_saving.contains(slot) || previous.command != null) {
        return const Right(unit);
      }
      await storage.write(
        slot,
        encode(text, null, photoIds: previous.photoIds),
      );
      return current(epoch)
          ? const Right(unit)
          : const Left(ConversationFailure.denied);
    } on ProtectedStorageException {
      return const Left(ConversationFailure.storage);
    } on FormatException {
      return const Left(ConversationFailure.invalid);
    }
  }

  @override
  Future<Either<ConversationFailure, Conversation>> apply(
    String chatId,
    ConversationAction action, {
    String text = '',
    List<String> photoIds = const [],
    void Function(String operationId)? onPrepared,
  }) async {
    if (sessions.current == null) return const Left(ConversationFailure.denied);
    final epoch = sessions.epoch, slot = key(chatId);
    if (!_saving.add(slot)) return const Left(ConversationFailure.conflict);
    var sent = false;
    try {
      final loaded = await read(chatId);
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      if (loaded.isLeft()) return Left(loaded.getLeft().toNullable()!);
      final conversation = loaded.getRight().toNullable()!,
          draft = decode(await storage.read(slot));
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      if (conversation.pendingUpload) {
        return const Left(ConversationFailure.conflict);
      }
      var envelope = draft.command;
      if (action == ConversationAction.retry) {
        if (envelope == null || !belongs(envelope, conversation.dialog)) {
          return const Left(ConversationFailure.conflict);
        }
        onPrepared?.call(envelope.operationId);
      } else {
        if (envelope != null) return const Left(ConversationFailure.conflict);
        final dialog = conversation.dialog;
        wire.ApiCommand command;
        switch (action) {
          case ConversationAction.send:
            if (!dialog.canSend) return const Left(ConversationFailure.closed);
            command = wire.MessageCommand(
              chatId: chatId,
              id: newOperationId(),
              original: text,
              photoIds: List.unmodifiable(
                photoIds.isEmpty ? draft.photoIds : photoIds,
              ),
              sender: 'user',
            );
          case ConversationAction.closeSupport:
            if (!dialog.canClose) return const Left(ConversationFailure.closed);
            command = wire.CloseSupportCommand(chatId: chatId);
          case ConversationAction.terminateNegotiation:
            if (!dialog.canTerminate ||
                dialog.jobId == null ||
                dialog.masterId == null) {
              return const Left(ConversationFailure.closed);
            }
            command = wire.TerminateNegotiationCommand(
              jobId: dialog.jobId!,
              masterId: dialog.masterId!,
              confirmed: true,
              reason: 'Participant explicitly ended negotiations',
            );
          case ConversationAction.retry:
            return const Left(ConversationFailure.conflict);
        }
        envelope = wire.CommandEnvelope.fromJson(
          wire.CommandEnvelope(
            operationId: newOperationId(),
            command: command,
          ).toJson(),
        );
        onPrepared?.call(envelope.operationId);
        await storage.write(
          slot,
          encode(
            action == ConversationAction.send ? text : draft.text,
            envelope,
            photoIds: envelope.command is wire.MessageCommand
                ? (envelope.command as wire.MessageCommand).photoIds
                : draft.photoIds,
          ),
        );
        if (!current(epoch)) return const Left(ConversationFailure.denied);
      }
      sent = true;
      final result = await api.command(envelope);
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      if (result.isLeft()) {
        final reason = failure(result.getLeft().toNullable()!);
        if (![
          ConversationFailure.unknownOutcome,
          ConversationFailure.network,
          ConversationFailure.timeout,
        ].contains(reason)) {
          await storage.write(
            slot,
            encode(
              envelope.command is wire.MessageCommand
                  ? (envelope.command as wire.MessageCommand).original
                  : draft.text,
              null,
              photoIds: envelope.command is wire.MessageCommand
                  ? (envelope.command as wire.MessageCommand).photoIds
                  : draft.photoIds,
            ),
          );
        }
        return Left(reason);
      }
      final refreshed = await read(chatId);
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      final record = refreshed.getRight().toNullable();
      if (record == null) return const Left(ConversationFailure.unknownOutcome);
      if (envelope.command case wire.MessageCommand(:final id)) {
        if (!record.messages.any((message) => message.id == id)) {
          return const Left(ConversationFailure.unknownOutcome);
        }
      } else if (record.dialog.mode != ConversationMode.closed) {
        return const Left(ConversationFailure.unknownOutcome);
      }
      await storage.write(
        slot,
        encode('', null, confirmedOperation: envelope.operationId),
      );
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      return Right(
        Conversation(
          dialog: record.dialog,
          messages: record.messages,
          draft: '',
          contactRequest: record.contactRequest,
          jobPhotoIds: record.jobPhotoIds,
          jobPhotosDenied: record.jobPhotosDenied,
          confirmedOperation: envelope.operationId,
        ),
      );
    } on ProtectedStorageException {
      return Left(
        sent ? ConversationFailure.unknownOutcome : ConversationFailure.storage,
      );
    } on FormatException {
      return const Left(ConversationFailure.invalid);
    } finally {
      _saving.remove(slot);
    }
  }

  @override
  Future<Either<ConversationFailure, Unit>> forget(String chatId) async {
    if (sessions.current == null) return const Left(ConversationFailure.denied);
    final epoch = sessions.epoch, slot = key(chatId);
    try {
      await storage.remove(slot);
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      await storage.remove('$slot:confirmed');
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      await chatUpload(chatId).clear();
      return current(epoch)
          ? const Right(unit)
          : const Left(ConversationFailure.denied);
    } on ProtectedStorageException {
      return const Left(ConversationFailure.storage);
    }
  }

  @override
  Future<Either<ConversationFailure, Conversation>> attachPhoto(
    String chatId,
    SelectedPhoto? source,
  ) async {
    if (sessions.current == null) return const Left(ConversationFailure.denied);
    final epoch = sessions.epoch,
        slot = key(chatId),
        journal = chatUpload(chatId);
    if (!_saving.add(slot)) return const Left(ConversationFailure.conflict);
    var sent = false;
    try {
      final loaded = await read(chatId);
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      if (loaded.isLeft()) return Left(loaded.getLeft().toNullable()!);
      final record = loaded.getRight().toNullable()!,
          draft = decode(await storage.read(slot));
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      if (draft.command != null ||
          source != null &&
              (!record.dialog.canPhoto ||
                  record.pendingUpload ||
                  draft.photoIds.isNotEmpty)) {
        return const Left(ConversationFailure.invalidPhoto);
      }
      final upload = source == null
          ? await journal.read()
          : await journal.start(chatId, source);
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      if (upload.referenceId != chatId) {
        return const Left(ConversationFailure.invalid);
      }
      if (upload.bytes != null) {
        sent = true;
        final stored = await api.uploadPhoto(
          upload.id,
          upload.operationId,
          wire.PhotoReferenceView(kind: 'chat', id: chatId),
          upload.mime,
          upload.bytes!,
        );
        if (!current(epoch)) return const Left(ConversationFailure.denied);
        if (stored.isLeft()) {
          return Left(failure(stored.getLeft().toNullable()!));
        }
      }
      await storage.write(
        slot,
        encode(draft.text, null, photoIds: [upload.id]),
      );
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      await journal.confirm();
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      await journal.clear();
      return current(epoch)
          ? await read(chatId)
          : const Left(ConversationFailure.denied);
    } on ProtectedStorageException {
      return Left(
        sent ? ConversationFailure.unknownOutcome : ConversationFailure.storage,
      );
    } on FormatException {
      return const Left(ConversationFailure.invalidPhoto);
    } finally {
      _saving.remove(slot);
    }
  }

  @override
  Future<Either<ConversationFailure, Conversation>> discardPhoto(
    String chatId,
  ) async {
    if (sessions.current == null) return const Left(ConversationFailure.denied);
    final epoch = sessions.epoch,
        slot = key(chatId),
        journal = chatUpload(chatId);
    if (!_saving.add(slot)) return const Left(ConversationFailure.conflict);
    try {
      final draft = decode(await storage.read(slot));
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      if (draft.command != null) {
        return const Left(ConversationFailure.conflict);
      }
      await storage.write(slot, encode(draft.text, null));
      if (!current(epoch)) return const Left(ConversationFailure.denied);
      await journal.clear();
      return current(epoch)
          ? await read(chatId)
          : const Left(ConversationFailure.denied);
    } on ProtectedStorageException {
      return const Left(ConversationFailure.storage);
    } on FormatException {
      return const Left(ConversationFailure.invalid);
    } finally {
      _saving.remove(slot);
    }
  }

  @override
  Future<Either<ConversationFailure, Uint8List>> photo(String photoId) async {
    if (sessions.current == null) return const Left(ConversationFailure.denied);
    final epoch = sessions.epoch, result = await api.photo(photoId);
    return current(epoch)
        ? result.mapLeft(failure)
        : const Left(ConversationFailure.denied);
  }

  @override
  Future<Either<ConversationFailure, String>> translate(
    ConversationMessage message,
    String locale,
  ) async {
    if (sessions.current == null) return const Left(ConversationFailure.denied);
    if (message.originalLanguage == locale || message.original.isEmpty) {
      return Right(message.original);
    }
    final epoch = sessions.epoch, key = '$epoch:$locale:${message.id}';
    final existing = _translating[key];
    if (existing != null) return existing;
    final future = api
        .post(
          '/api/v1/translations/message',
          wire.MessageTranslationEnvelope(
            messageId: message.id,
            target: locale,
          ).toJson(),
          wire.MessageTranslationView.fromJson,
        )
        .then((result) {
          if (!current(epoch)) {
            return const Left<ConversationFailure, String>(
              ConversationFailure.denied,
            );
          }
          return result
              .mapLeft(failure)
              .flatMap(
                (value) =>
                    value.original == message.original && value.locale == locale
                    ? Right<ConversationFailure, String>(value.translated)
                    : const Left<ConversationFailure, String>(
                        ConversationFailure.invalid,
                      ),
              );
        });
    _translating[key] = future;
    try {
      return await future;
    } finally {
      _translating.remove(key);
    }
  }
}
