CREATE TABLE deliveries_next (
  delivery_id TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES domain_events(event_id), recipient_id TEXT NOT NULL,
  recipient_role TEXT NOT NULL CHECK(recipient_role IN('client','master','admin')), channel TEXT NOT NULL,
  attempt INTEGER NOT NULL CHECK(attempt>0), status TEXT NOT NULL CHECK(status IN('requested','pending','delivered','failed','accepted','unknown')),
  UNIQUE(event_id,recipient_id,channel)
) STRICT;
INSERT INTO deliveries_next SELECT * FROM deliveries;
DROP TABLE deliveries;
ALTER TABLE deliveries_next RENAME TO deliveries;

-- Environment-local credentials. These are deliberately absent from logical transfer.
CREATE TABLE push_bindings (
  provider TEXT NOT NULL, device TEXT NOT NULL, binding_id TEXT NOT NULL,
  user_id TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN('client','master')),
  boundary TEXT, token_digest TEXT NOT NULL, session_digest TEXT NOT NULL, sealed TEXT NOT NULL,
  PRIMARY KEY(provider,device), UNIQUE(provider,binding_id), UNIQUE(provider,token_digest)
) STRICT;
CREATE INDEX push_bindings_recipient ON push_bindings(provider,user_id,role);
CREATE TABLE push_unbound_sessions (
  provider TEXT NOT NULL, device TEXT NOT NULL, session_digest TEXT NOT NULL,
  PRIMARY KEY(provider,device,session_digest)
) STRICT;
CREATE TABLE push_invalid_tokens (
  provider TEXT NOT NULL, token_digest TEXT NOT NULL,
  PRIMARY KEY(provider,token_digest)
) STRICT;
