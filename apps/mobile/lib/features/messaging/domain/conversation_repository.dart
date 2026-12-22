import 'package:fpdart/fpdart.dart';

import 'dart:typed_data';

enum ConversationFailure {
  denied,
  network,
  timeout,
  invalid,
  conflict,
  unavailable,
  unknownOutcome,
  storage,
  textRejected,
  closed,
  invalidPhoto,
  translationPending,
}

enum ConversationAction { send, closeSupport, terminateNegotiation, retry }

enum ConversationMode { temporary, working, support, closed }

enum SupportBasis { contact, repayment, resolution }

enum ConversationDeadlineKind { publication, reservation }

enum SupportRequestStatus { pending, opened, withdrawn }

enum SupportAction { submit, withdraw, cancel, prepareAttachments, retry }

final class SelectedPhoto {
  const SelectedPhoto(this.bytes, this.mime);
  final Uint8List bytes;
  final String mime;
}

abstract interface class PhotoPicker {
  Future<Either<ConversationFailure, SelectedPhoto?>> pick();

  /// A bounded selection, consumed one source at a time. Cancelling the
  /// subscription releases any remaining selection. Cancellation emits no item.
  Stream<Either<ConversationFailure, SelectedPhoto>> pickMany(int limit);
}

final class ContactRequest {
  const ContactRequest({
    required this.id,
    required this.reason,
    required this.photoIds,
    required this.status,
    this.chatId,
    this.createdAt,
    this.chatMode,
    this.originalLanguage,
  });
  final String id, reason;
  final List<String> photoIds;
  final SupportRequestStatus status;
  final String? chatId;
  final int? createdAt;
  final ConversationMode? chatMode;
  final String? originalLanguage;
}

final class SupportDesk {
  const SupportDesk({
    required this.requests,
    this.activeChats = const [],
    required this.photoLimit,
    required this.policyVersion,
    required this.reason,
    this.photoIds = const [],
    this.attachmentSetId,
    this.pendingOperation,
    this.pendingUpload = false,
    this.pendingAction,
    this.confirmedOperation,
  });
  final List<ContactRequest> requests;
  final List<DialogSummary> activeChats;
  bool get canRequest =>
      activeChats.isEmpty &&
      !requests.any(
        (request) =>
            request.status == SupportRequestStatus.pending ||
            (request.status == SupportRequestStatus.opened &&
                request.chatMode != ConversationMode.closed),
      );
  final int photoLimit;
  final String policyVersion, reason;
  final List<String> photoIds;
  final String? attachmentSetId, pendingOperation;
  final bool pendingUpload;
  final SupportAction? pendingAction;
  final String? confirmedOperation;
}

final class DialogSummary {
  const DialogSummary({
    required this.id,
    required this.support,
    required this.mode,
    required this.canSend,
    required this.canPhoto,
    required this.canClose,
    required this.canTerminate,
    this.jobId,
    this.masterId,
    this.deadline,
    this.reminderAt,
    this.originalLanguage,
    this.counterpartId,
    this.counterpartName,
    this.lastMessageAt,
    this.actionDeadlines = const [],
    this.jobLabels = const {},
    this.basis,
    this.basisId,
    this.deadlineKind,
    this.publishedAt,
    this.publicationProtected = false,
    this.closedByExpiry = false,
  });
  final String id;
  final bool support, canSend, canPhoto, canClose, canTerminate;
  final ConversationMode mode;
  final String? jobId, masterId, originalLanguage;
  final int? deadline, reminderAt, publishedAt;
  final bool publicationProtected, closedByExpiry;
  final String? counterpartId, counterpartName;
  final int? lastMessageAt;
  final List<({String kind, int at})> actionDeadlines;
  final Map<String, String> jobLabels;
  final SupportBasis? basis;
  final String? basisId;
  final ConversationDeadlineKind? deadlineKind;
}

final class ConversationMessage {
  const ConversationMessage({
    required this.id,
    required this.original,
    required this.photoIds,
    required this.at,
    required this.fromHelpy,
    required this.mine,
    this.originalLanguage,
  });
  final String id, original;
  final String? originalLanguage;
  final List<String> photoIds;
  final int at;
  final bool fromHelpy, mine;
}

final class Conversation {
  const Conversation({
    required this.dialog,
    required this.messages,
    required this.draft,
    this.pendingOperation,
    this.draftPhotoIds = const [],
    this.pendingUpload = false,
    this.contactRequest,
    this.pendingAction,
    this.confirmedOperation,
    this.jobPhotoIds = const [],
    this.jobPhotosDenied = false,
  });
  final DialogSummary dialog;
  final List<ConversationMessage> messages;
  final String draft;
  final String? pendingOperation;
  final List<String> draftPhotoIds;
  final bool pendingUpload;
  final ContactRequest? contactRequest;
  final ConversationAction? pendingAction;
  final String? confirmedOperation;
  final List<String> jobPhotoIds;
  final bool jobPhotosDenied;
}

/// Results of one refresh. The list and the selected chat share the same
/// fresh dialog admission read; the detail still has its own server checks.
final class ConversationReadCycle {
  const ConversationReadCycle({required this.dialogs, this.selected});
  final Future<Either<ConversationFailure, List<DialogSummary>>> dialogs;
  final Future<Either<ConversationFailure, Conversation>>? selected;
}

abstract interface class ConversationRepository {
  Future<Either<ConversationFailure, SupportDesk>> support();
  Future<Either<ConversationFailure, Unit>> checkpointSupport(String reason);
  Future<Either<ConversationFailure, SupportDesk>> applySupport(
    SupportAction action, {
    String reason = '',
    String? requestId,
    void Function(String operationId)? onPrepared,
  });
  Future<Either<ConversationFailure, SupportDesk>> attachSupportPhoto(
    SelectedPhoto? source,
  );
  Future<Either<ConversationFailure, SupportDesk>> removeSupportPhoto(
    String photoId,
  );
  Future<Either<ConversationFailure, List<DialogSummary>>> dialogs();
  ConversationReadCycle readCycle(String? chatId);
  Future<Either<ConversationFailure, Conversation>> read(String chatId);
  Future<Either<ConversationFailure, Unit>> forget(String chatId);
  Future<Either<ConversationFailure, Uint8List>> photo(String photoId);
  Future<Either<ConversationFailure, Conversation>> attachPhoto(
    String chatId,
    SelectedPhoto? source,
  );
  Future<Either<ConversationFailure, Conversation>> discardPhoto(String chatId);
  Future<Either<ConversationFailure, Unit>> checkpoint(
    String chatId,
    String text,
  );
  Future<Either<ConversationFailure, Conversation>> apply(
    String chatId,
    ConversationAction action, {
    String text = '',
    List<String> photoIds = const [],
    void Function(String operationId)? onPrepared,
  });
  Future<Either<ConversationFailure, String>> translate(
    ConversationMessage message,
    String locale,
  );
}

/// A separate control read for a scheduled policy activation without an event.
abstract interface class SupportPolicyReader {
  Future<Either<ConversationFailure, String>> supportPolicyVersion();
}
