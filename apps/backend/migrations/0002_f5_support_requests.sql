-- Separate requests/attachment sets; none is a chat before support is confirmed.
CREATE TABLE support_attachment_sets (
 set_id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(user_id),
 user_role TEXT NOT NULL CHECK(user_role IN('client','master')), created_at INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN('open','submitted','cancelled')),
 request_id TEXT REFERENCES support_requests(request_id)
) STRICT;
CREATE TABLE support_requests (
 request_id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(user_id),
 user_role TEXT NOT NULL CHECK(user_role IN('client','master')), created_at INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN('pending','opened','withdrawn')),
 attachment_set_id TEXT REFERENCES support_attachment_sets(set_id),
 chat_id TEXT REFERENCES chat_threads(chat_id), request_payload TEXT NOT NULL
) STRICT;
CREATE TABLE photo_metadata_f5 (
 photo_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, format TEXT NOT NULL,
 business_ref_kind TEXT NOT NULL CHECK(business_ref_kind IN('profile','job','chat','support_draft')),
 business_ref_id TEXT NOT NULL, present INTEGER NOT NULL CHECK(present IN(0,1))
) STRICT;
INSERT INTO photo_metadata_f5 SELECT * FROM photo_metadata;
DROP TABLE photo_metadata;
ALTER TABLE photo_metadata_f5 RENAME TO photo_metadata;
