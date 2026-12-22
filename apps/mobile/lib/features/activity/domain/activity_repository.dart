import 'package:fpdart/fpdart.dart';

// Domain values only: transport representation is mapped in Data.
typedef RepaymentConfiguration = ({
  String method,
  String revision,
  String instruction,
  String? recipient,
  String? bank,
  String? account,
  String? promptPayId,
  String? qrPng,
  String? actionUrl,
});
typedef RepaymentInstructionDetails = ({
  String requestId,
  String masterId,
  String agreementId,
  String amount,
  String currency,
  RepaymentConfiguration configuration,
});

enum ActivityFailure {
  denied,
  network,
  unavailable,
  invalid,
  conflict,
  uncertain,
  storage,
}

enum ActivitySection { finance, inbox, preferences }

final class ActivityResource {
  const ActivityResource({
    required this.id,
    required this.kind,
    required this.state,
    required this.subjectId,
    this.chatId,
    this.deadline,
    this.financialRecord,
  });
  final String id, kind, state, subjectId;
  final String? chatId;
  final int? deadline;
  final FinancialEntry? financialRecord;
}

abstract interface class ActivityResourceRepository {
  Future<Either<ActivityFailure, ActivityResource>> resource(
    String kind,
    String id,
  );
}

final class FinancialEntry {
  const FinancialEntry({
    required this.id,
    required this.kind,
    required this.amount,
    required this.state,
    required this.attempts,
    this.receipt,
    this.jobId,
    this.supportChatId,
    this.agreedAmount,
    this.method,
    this.at = 0,
    this.receivedAt,
    this.publicReceiptNumber,
    this.instruction,
    this.instructionHistory = const [],
  });
  final String id, kind, amount, state;
  final List<({String id, String amount, String status})> attempts;
  final ({String id, String amount, String evidence})? receipt;
  final String? jobId, supportChatId;
  final String? agreedAmount, method;
  final int at;
  final int? receivedAt;
  final String? publicReceiptNumber;
  final RepaymentInstructionDetails? instruction;
  final List<RepaymentInstructionDetails> instructionHistory;
}

final class InboxEntry {
  const InboxEntry({
    required this.id,
    required this.type,
    required this.at,
    this.original,
    this.status,
    this.resourceKind,
    this.resourceId,
    this.chatId,
    this.deliveries = const [],
    this.jobLabels = const {},
    this.counterpartId,
    this.counterpartName,
    this.counterpartRole,
  });
  final String id, type;
  final int at;
  final String? original, status, resourceKind, resourceId;
  final String? chatId;
  final List<({String channel, String status, int attempt})> deliveries;
  final Map<String, String> jobLabels;
  final String? counterpartId, counterpartName, counterpartRole;

  String get key => type == 'inbox_message' ? 'message:$id' : 'event:$id';
  int compareChronological(InboxEntry other) {
    final order = other.at.compareTo(at);
    return order != 0 ? order : other.key.compareTo(key);
  }
}

final class ActivitySnapshot {
  const ActivitySnapshot({
    required this.financial,
    required this.inbox,
    required this.eventTypes,
    required this.availableChannels,
    required this.events,
    required this.channels,
    required this.sound,
    this.debt,
    this.thresholdSource,
    this.financialCursor,
    this.inboxCursor,
    this.pendingOperation,
    this.activeRepaymentId,
  });
  final List<FinancialEntry> financial;
  final List<InboxEntry> inbox;
  final List<String> eventTypes, availableChannels, events, channels;
  final bool sound;
  final ({String amount, String threshold, bool cashAvailable})? debt;
  final String? financialCursor, inboxCursor, pendingOperation, thresholdSource;
  final String? activeRepaymentId;
}

abstract interface class ActivityRepository {
  Future<Either<ActivityFailure, ActivitySnapshot>> load({
    String? financialCursor,
    String? inboxCursor,
    ActivitySection? section,
    bool unreadOnly = false,
  });
  Future<Either<ActivityFailure, Unit>> requestRepayment(String amount);
  Future<Either<ActivityFailure, Unit>> preferences(
    List<String> events,
    List<String> channels,
    bool sound,
  );
  Future<Either<ActivityFailure, Unit>> retry({ActivitySection? section});
}
