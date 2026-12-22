CREATE TABLE saved_translations (
 translation_id TEXT PRIMARY KEY,
 resource_kind TEXT NOT NULL CHECK(resource_kind IN('message','support_request')),
 resource_id TEXT NOT NULL,
 message_id TEXT REFERENCES chat_messages(message_id) ON DELETE CASCADE,
 request_id TEXT REFERENCES support_requests(request_id) ON DELETE CASCADE,
 target TEXT NOT NULL, provider_version TEXT NOT NULL, source_fingerprint TEXT NOT NULL,
 claim_id TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN('pending','ready','failed')),
 at INTEGER NOT NULL, pending_until INTEGER, translated TEXT, error_code TEXT,
 CHECK((resource_kind='message' AND message_id IS NOT NULL AND message_id=resource_id AND request_id IS NULL)
    OR (resource_kind='support_request' AND request_id IS NOT NULL AND request_id=resource_id AND message_id IS NULL)),
 CHECK((status='pending' AND pending_until IS NOT NULL AND pending_until>at AND translated IS NULL AND error_code IS NULL)
    OR (status='ready' AND pending_until IS NULL AND translated IS NOT NULL AND error_code IS NULL)
    OR (status='failed' AND pending_until IS NULL AND translated IS NULL AND error_code IS NOT NULL AND error_code IN('TranslationUnavailable','TextRejected','TextSafetyUnavailable')))
) STRICT;
CREATE INDEX saved_translations_resource ON saved_translations(resource_kind,resource_id);
