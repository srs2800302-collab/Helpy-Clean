/// Calls retain invocation order, including after a caller times out. A completed
/// write survives process recreation; clear revokes all keys and stored records.
/// Adapters fail with ProtectedStorageException, never an empty-success fallback.
abstract interface class ProtectedStorage {
  Future<String?> read(String key);
  Future<void> write(String key, String value);
  Future<void> remove(String key);
  Future<void> clear();
}

final class ProtectedStorageException implements Exception {
  const ProtectedStorageException();
}
