import 'dart:convert';

import '../../storage/protected_storage.dart';
import '../domain/workspace_state.dart';

final class ProtectedWorkspaceRepository implements WorkspaceRepository {
  const ProtectedWorkspaceRepository(this.storage);
  final ProtectedStorage storage;
  static const key = 'working-state-v1';

  @override
  Future<WorkspaceSnapshot?> read(String scope) async {
    final text = await storage.read(key);
    if (text == null) return null;
    final Object? value = jsonDecode(text);
    if (value is! Map<String, Object?> || value['version'] != 1) {
      throw const FormatException('Unsupported workspace record');
    }
    // Never use a record from another environment, account or role.
    if (value['scope'] != scope) return null;
    return WorkspaceSnapshot.fromJson(value['snapshot']);
  }

  @override
  Future<void> write(String scope, WorkspaceSnapshot snapshot) => storage.write(
    key,
    jsonEncode({'version': 1, 'scope': scope, 'snapshot': snapshot.toJson()}),
  );
}
