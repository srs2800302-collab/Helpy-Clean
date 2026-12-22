import 'dart:convert';

import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;

import '../../../core/api_transport.dart';
import '../../../core/new_operation_id.dart';
import '../../../core/session/domain/session_repository.dart';
import '../../../core/storage/protected_storage.dart';
import '../domain/activity_repository.dart';

final class ApiActivityRepository
    implements ActivityRepository, ActivityResourceRepository {
  ApiActivityRepository(this.api, this.sessions, this.storage);
  final ApiTransport api;
  final SessionRepository sessions;
  final ProtectedStorage storage;
  void Function()? notificationPreferencesChanged;
  @override
  Future<Either<ActivityFailure, ActivityResource>> resource(
    String kind,
    String id,
  ) async {
    final epoch = sessions.epoch;
    if (sessions.current == null) return const Left(ActivityFailure.denied);
    final result = await api.query(
      wire.AdministrativeResourceQuery(kind: kind, id: id),
    );
    if (!current(epoch)) return const Left(ActivityFailure.denied);
    return result.fold((value) => Left(failure(value)), (value) {
      if (value is! wire.AdministrativeResourceQueryView ||
          value.resource.id != id ||
          value.resource.kind != kind) {
        return const Left(ActivityFailure.invalid);
      }
      final item = value.resource;
      return Right(
        ActivityResource(
          id: item.id,
          kind: item.kind,
          state: item.state,
          subjectId: item.subjectId,
          chatId: item.chatId,
          deadline: item.deadline,
          financialRecord: item.financialRecord == null
              ? null
              : financialEntry(item.financialRecord!),
        ),
      );
    });
  }

  RepaymentInstructionDetails _instruction(wire.RepaymentInstruction value) => (
    requestId: value.requestId,
    masterId: value.masterId,
    agreementId: value.agreementId,
    amount: value.amount.value,
    currency: value.currency,
    configuration: (
      method: value.configuration.method,
      revision: value.configuration.revision,
      instruction: value.configuration.instruction,
      recipient: value.configuration.recipient,
      bank: value.configuration.bank,
      account: value.configuration.account,
      promptPayId: value.configuration.promptPayId,
      qrPng: value.configuration.qrPng,
      actionUrl: value.configuration.actionUrl,
    ),
  );

  FinancialEntry financialEntry(wire.FinancialRecordView record) =>
      FinancialEntry(
        id: record.id,
        jobId: record.jobId,
        kind: record.kind,
        amount: record.amount.value,
        state: record.state,
        attempts: record.attempts
            .map(
              (attempt) => (
                id: attempt.id,
                amount: attempt.amount.value,
                status: attempt.status,
              ),
            )
            .toList(growable: false),
        receipt: record.receipt == null
            ? null
            : (
                id: record.receipt!.id,
                amount: record.receipt!.amount.value,
                evidence: record.receipt!.evidence,
              ),
        supportChatId: record.repayment?.supportChatId,
        agreedAmount: record.repayment?.agreedAmount?.value,
        method: record.repayment?.method,
        at: record.at,
        receivedAt: record.receipt?.at,
        publicReceiptNumber: record.receipt?.publicNumber,
        instruction: record.instruction == null
            ? null
            : _instruction(record.instruction!),
        instructionHistory: List.unmodifiable(
          (record.instructionHistory ?? const <wire.RepaymentInstruction>[])
              .map(_instruction),
        ),
      );

  final _sending = <String>{};
  String key([ActivitySection? section]) =>
      'activity${section == null ? '' : '-${section.name}'}:${jsonEncode([api.baseUrl, sessions.current?.userId, sessions.current?.role.name])}';
  Future<wire.CommandEnvelope?> stored(
    ActivitySection section,
    int epoch,
  ) async {
    final slot = key(section), value = pending(await storage.read(slot));
    if (!current(epoch)) return null;
    if (value != null) return value;
    final legacy = pending(await storage.read(key()));
    if (!current(epoch) || legacy == null) return null;
    final belongs = legacy.command is wire.RequestRepaymentCommand
        ? ActivitySection.finance
        : ActivitySection.preferences;
    if (belongs != section) return null;
    await storage.write(slot, jsonEncode(legacy.toJson()));
    if (!current(epoch)) return null;
    await storage.remove(key());
    return legacy;
  }

  bool current(int epoch) =>
      sessions.current != null && epoch == sessions.epoch;
  ActivityFailure failure(TransportFailure value) => value.outcomeUnknown
      ? ActivityFailure.uncertain
      : switch (value.kind) {
          TransportFailureKind.denied => ActivityFailure.denied,
          TransportFailureKind.network ||
          TransportFailureKind.timeout => ActivityFailure.network,
          TransportFailureKind.invalid => ActivityFailure.invalid,
          _ =>
            value.code == wire.ApiErrorCode.Conflict
                ? ActivityFailure.conflict
                : ActivityFailure.unavailable,
        };
  wire.CommandEnvelope? pending(String? text) {
    if (text == null) return null;
    final envelope = wire.CommandEnvelope.fromJson(jsonDecode(text)),
        command = envelope.command;
    if (command is wire.RequestRepaymentCommand) {
      if (sessions.current?.role != UserRole.master || !command.confirmed) {
        throw const FormatException('Invalid financial intent');
      }
    } else if (command is wire.PreferencesCommand) {
      if (command.preference.userId != sessions.current?.userId ||
          command.preference.role != sessions.current?.role.name) {
        throw const FormatException('Invalid preference intent');
      }
    } else {
      throw const FormatException('Invalid activity intent');
    }
    return envelope;
  }

  @override
  Future<Either<ActivityFailure, ActivitySnapshot>> load({
    String? financialCursor,
    String? inboxCursor,
    ActivitySection? section,
    bool unreadOnly = false,
  }) async {
    if (sessions.current == null) return const Left(ActivityFailure.denied);
    final epoch = sessions.epoch;
    try {
      final saved = section == ActivitySection.inbox
          ? null
          : section == null
          ? await stored(ActivitySection.finance, epoch) ??
                await stored(ActivitySection.preferences, epoch)
          : await stored(section, epoch);
      if (!current(epoch)) return const Left(ActivityFailure.denied);
      final finance = section == null || section == ActivitySection.finance
          ? await api.query(
              wire.FinancialOverviewQuery(
                masterId: null,
                cursor: financialCursor,
                limit: 20,
              ),
            )
          : Right<TransportFailure, wire.ApiQueryValue>(
              wire.FinancialOverviewQueryView(
                debt: null,
                records: const [],
                nextCursor: null,
              ),
            );
      if (!current(epoch)) return const Left(ActivityFailure.denied);
      if (finance.isLeft()) {
        return Left(failure(finance.getLeft().toNullable()!));
      }
      final inbox = section == null || section == ActivitySection.inbox
          ? await api.query(
              wire.PlatformInboxQuery(
                cursor: inboxCursor,
                limit: 20,
                unreadOnly: unreadOnly ? true : null,
              ),
            )
          : Right<TransportFailure, wire.ApiQueryValue>(
              wire.PlatformInboxQueryView(
                events: const [],
                messages: const [],
                nextCursor: null,
              ),
            );
      if (!current(epoch)) return const Left(ActivityFailure.denied);
      if (inbox.isLeft()) return Left(failure(inbox.getLeft().toNullable()!));
      final preferences =
          section == null || section == ActivitySection.preferences
          ? await api.query(const wire.NotificationSettingsQuery())
          : Right<TransportFailure, wire.ApiQueryValue>(
              wire.NotificationSettingsQueryView(
                preference: null,
                channels: const [],
                eventTypes: const [],
              ),
            );
      if (!current(epoch)) return const Left(ActivityFailure.denied);
      if (preferences.isLeft()) {
        return Left(failure(preferences.getLeft().toNullable()!));
      }
      final money = finance.getRight().toNullable(),
          messages = inbox.getRight().toNullable(),
          settings = preferences.getRight().toNullable();
      if (money is! wire.FinancialOverviewQueryView ||
          messages is! wire.PlatformInboxQueryView ||
          settings is! wire.NotificationSettingsQueryView ||
          money.records.any(
            (record) => record.beneficiaryId != sessions.current!.userId,
          ) ||
          settings.preference != null &&
              (settings.preference!.userId != sessions.current!.userId ||
                  settings.preference!.role != sessions.current!.role.name)) {
        return const Left(ActivityFailure.invalid);
      }
      return Right(
        ActivitySnapshot(
          financial: money.records.map(financialEntry).toList(growable: false),
          inbox: [
            ...messages.events.map(
              (event) => InboxEntry(
                id: event.id,
                type: event.type,
                at: event.at,
                status: event.status,
                resourceKind: event.resource?.kind,
                resourceId: event.resource?.id,
                chatId: event.resource?.chatId,
                jobLabels: {
                  for (final label
                      in event.resource?.jobLabels ??
                          const <wire.LocalizedJobLabel>[])
                    label.locale: label.text,
                },
                counterpartId: event.resource?.counterpartId,
                counterpartName: event.resource?.counterpartName,
                counterpartRole: event.resource?.counterpartRole,
                deliveries: event.deliveries
                    .map(
                      (delivery) => (
                        channel: delivery.channel,
                        status: delivery.status,
                        attempt: delivery.attempt,
                      ),
                    )
                    .toList(growable: false),
              ),
            ),
            ...messages.messages.map(
              (message) => InboxEntry(
                id: message.id,
                type: 'inbox_message',
                at: message.at,
                original: message.original,
              ),
            ),
          ]..sort((a, b) => a.compareChronological(b)),
          eventTypes: settings.eventTypes,
          availableChannels: settings.channels,
          events: settings.preference?.eventTypes ?? const [],
          channels: settings.preference?.channels ?? const [],
          sound: settings.preference?.soundRequested ?? false,
          thresholdSource: money.debt?.thresholdSource,
          debt: money.debt == null
              ? null
              : (
                  amount: money.debt!.outstandingDebt.value,
                  threshold: money.debt!.effectiveMasterDebtThreshold.value,
                  cashAvailable: money.debt!.cashAvailable,
                ),
          financialCursor: money.nextCursor,
          inboxCursor: messages.nextCursor,
          pendingOperation: saved?.operationId,
          activeRepaymentId: money.activeRepaymentId,
        ),
      );
    } on ProtectedStorageException {
      return const Left(ActivityFailure.storage);
    } on FormatException {
      return const Left(ActivityFailure.invalid);
    }
  }

  @override
  Future<Either<ActivityFailure, Unit>> requestRepayment(String amount) async {
    if (sessions.current?.role != UserRole.master) {
      return const Left(ActivityFailure.denied);
    }
    try {
      final epoch = sessions.epoch;
      final saved = await stored(ActivitySection.finance, epoch);
      if (!current(epoch)) return const Left(ActivityFailure.denied);
      if (saved != null) {
        return await send(null, section: ActivitySection.finance);
      }
      return await send(
        wire.RequestRepaymentCommand(
          id: newOperationId(),
          amount: wire.DecimalMoney(amount),
          confirmed: true,
        ),
      );
    } on FormatException {
      return const Left(ActivityFailure.invalid);
    }
  }

  @override
  Future<Either<ActivityFailure, Unit>> preferences(
    List<String> events,
    List<String> channels,
    bool sound,
  ) async {
    final identity = sessions.current;
    if (identity == null) return const Left(ActivityFailure.denied);
    return send(
      wire.PreferencesCommand(
        preference: wire.NotificationPreference(
          userId: identity.userId,
          role: identity.role.name,
          eventTypes: List.of(events),
          channels: List.of(channels),
          soundRequested: sound,
        ),
      ),
    );
  }

  Future<Either<ActivityFailure, Unit>> send(
    wire.ApiCommand? command, {
    ActivitySection? section,
  }) async {
    if (sessions.current == null) return const Left(ActivityFailure.denied);
    section ??= command is wire.PreferencesCommand
        ? ActivitySection.preferences
        : ActivitySection.finance;
    final slot = key(section);
    if (_sending.contains(slot)) return const Left(ActivityFailure.conflict);
    _sending.add(slot);
    final epoch = sessions.epoch;
    try {
      var envelope = await stored(section, epoch);
      if (!current(epoch)) return const Left(ActivityFailure.denied);
      if (command != null) {
        if (envelope != null) return const Left(ActivityFailure.conflict);
        envelope = wire.CommandEnvelope(
          operationId: newOperationId(),
          command: command,
        );
        await storage.write(slot, jsonEncode(envelope.toJson()));
        if (!current(epoch)) return const Left(ActivityFailure.denied);
      }
      if (envelope == null) return const Left(ActivityFailure.invalid);
      final result = await api.command(envelope);
      if (!current(epoch)) return const Left(ActivityFailure.denied);
      final rejected = result.getLeft().toNullable();
      if (rejected != null) {
        if (!rejected.outcomeUnknown &&
            rejected.kind == TransportFailureKind.api &&
            !{
              wire.ApiErrorCode.RepositoryUnavailable,
              wire.ApiErrorCode.RepositoryOutcomeUnknown,
              wire.ApiErrorCode.InfrastructureUnavailable,
            }.contains(rejected.code)) {
          await storage.remove(slot);
        }
        return Left(failure(rejected));
      }
      await storage.remove(slot);
      if (!current(epoch)) return const Left(ActivityFailure.denied);
      if (envelope.command is wire.PreferencesCommand) {
        notificationPreferencesChanged?.call();
      }
      return const Right(unit);
    } on ProtectedStorageException {
      return const Left(ActivityFailure.storage);
    } on FormatException {
      return const Left(ActivityFailure.invalid);
    } finally {
      _sending.remove(slot);
    }
  }

  @override
  Future<Either<ActivityFailure, Unit>> retry({
    ActivitySection? section,
  }) async {
    try {
      if (section == null) {
        final epoch = sessions.epoch;
        section = await stored(ActivitySection.finance, epoch) != null
            ? ActivitySection.finance
            : ActivitySection.preferences;
      }
      return await send(null, section: section);
    } on ProtectedStorageException {
      return const Left(ActivityFailure.storage);
    } on FormatException {
      return const Left(ActivityFailure.invalid);
    }
  }
}
