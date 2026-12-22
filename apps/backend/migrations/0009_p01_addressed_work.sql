-- Rebuildable lookup data. Domain events and timers remain canonical and are
-- still verified by their consumers; logical import replays the same triggers.
CREATE TABLE p01_event_keys (
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  event_id TEXT NOT NULL REFERENCES domain_events(event_id) ON DELETE CASCADE,
  PRIMARY KEY(kind,value,event_id)
) WITHOUT ROWID;
CREATE INDEX p01_event_keys_owner ON p01_event_keys(event_id);
CREATE VIEW p01_event_key_source AS
WITH fields AS NOT MATERIALIZED (
  SELECT e.event_id,e.type,e.subject_id,j.key AS section,
    json_extract(f.value,'$[0]') AS name,json_extract(f.value,'$[1][1]') AS value
  FROM domain_events e,json_each(json_object('context',json(e.context_payload),'proof',json(e.proof_payload),'facts',json(e.facts_payload))) j,
    json_each(j.value,'$.value[1]') f
), nested AS NOT MATERIALIZED (
  SELECT f.event_id,f.section,f.name AS parent,json_extract(j.value,'$[0]') AS name,json_extract(j.value,'$[1][1]') AS value
  FROM fields f,json_each(CASE WHEN json_valid(f.value) THEN f.value END) j
  WHERE f.section='proof' AND f.name IN ('message','request','set','operation','outcome','offer','resolution','receipt') AND json_valid(f.value)
)
SELECT event_id, CASE section
  WHEN 'context' THEN 'context:'||name
  WHEN 'facts' THEN 'facts:'||name
  ELSE 'proof:'||name END AS kind,CASE WHEN section='proof' AND name='initialMethods' THEN 'present' ELSE value END AS value
FROM fields WHERE (section='proof' AND name='initialMethods' OR typeof(value)='text') AND (
  (section='context' AND name IN ('jobId','chatId','requestId','userId','basisId','masterId')) OR
  (section='facts' AND name IN ('jobId','chatId','receiptId','recipientId')) OR
  (section='proof' AND (name IN ('jobId','linkedJobId','initialMethods') OR name='kind' AND value='catalog')))
UNION ALL
SELECT event_id,'proof:'||parent||':'||name,value FROM nested
WHERE typeof(value)='text' AND name IN ('id','chatId','operationId')
UNION ALL
SELECT f.event_id,'proof:refusal:masterId',json_extract(r.value,'$[1][1]')
FROM fields f,json_each(CASE WHEN f.section='proof' AND f.name='refusal' AND json_valid(f.value) THEN f.value END) p,
  json_each(p.value,'$[1][1]') r
WHERE json_extract(p.value,'$[0]')='record' AND json_extract(r.value,'$[0]')='masterId' AND json_extract(r.value,'$[1][0]')='string'
UNION ALL
SELECT event_id,'read:source',json_extract(j.value,'$[1]') FROM fields f,json_each(CASE WHEN json_valid(f.value) THEN f.value END) j
WHERE f.section='proof' AND f.name='eventIds' AND json_valid(f.value) AND json_extract(j.value,'$[0]')='string'
UNION ALL
SELECT event_id,'retention:fact',json_extract(j.value,'$[1][1]')
FROM domain_events e,json_each(e.retentions_payload,'$.value[1]') r,json_each(r.value,'$[1]') j
WHERE json_extract(j.value,'$[0]')='id' AND json_extract(j.value,'$[1][0]')='string';

INSERT OR IGNORE INTO p01_event_keys SELECT kind,value,event_id FROM p01_event_key_source;
CREATE TRIGGER p01_event_keys_insert AFTER INSERT ON domain_events BEGIN
  INSERT OR IGNORE INTO p01_event_keys SELECT kind,value,event_id FROM p01_event_key_source WHERE event_id=NEW.event_id;
END;
-- The only ordinary event update is proof redaction, but keep the index
-- correct for diagnosis and maintenance writes as well.
CREATE TRIGGER p01_event_keys_update AFTER UPDATE ON domain_events BEGIN
  DELETE FROM p01_event_keys WHERE event_id=OLD.event_id;
  INSERT OR IGNORE INTO p01_event_keys SELECT kind,value,event_id FROM p01_event_key_source WHERE event_id=NEW.event_id;
END;

CREATE INDEX p01_job_threads ON chat_threads(job_id,chat_id) WHERE job_id IS NOT NULL;
CREATE INDEX p01_support_basis_threads ON chat_threads(basis,basis_id,chat_id) WHERE basis_id IS NOT NULL;
CREATE INDEX p01_events_subject_type ON domain_events(subject_id,type);
CREATE INDEX p01_financial_job ON financial_obligations(job_id);
CREATE INDEX p01_translation_message ON saved_translations(message_id) WHERE message_id IS NOT NULL;
CREATE INDEX p01_ledger_master ON ledger_entries(master_id);
CREATE INDEX p01_open_repayment_master ON debt_repayments(master_id,request_id) WHERE status IN ('requested','agreed');
CREATE INDEX p01_refusal_master ON refusal_records(master_id);
CREATE INDEX p01_event_operation ON domain_events(operation_id,type);
-- Positive, derivable cache witnesses are local to the target database. A
-- legacy/restored translation is rechecked against its exact source once.
CREATE TABLE p01_translation_ready (
  message_id TEXT NOT NULL REFERENCES chat_messages(message_id) ON DELETE CASCADE,
  target TEXT NOT NULL, provider_version TEXT NOT NULL,
  translation_id TEXT NOT NULL REFERENCES saved_translations(translation_id) ON DELETE CASCADE,
  PRIMARY KEY(message_id,target,provider_version)
) WITHOUT ROWID;
CREATE INDEX p01_translation_witness_id ON p01_translation_ready(translation_id);
CREATE TRIGGER p01_translation_source_update AFTER UPDATE OF original,original_language,chat_id ON chat_messages BEGIN
  DELETE FROM p01_translation_ready WHERE message_id=OLD.message_id;
END;
CREATE TRIGGER p01_translation_cache_update AFTER UPDATE ON saved_translations BEGIN
  DELETE FROM p01_translation_ready WHERE translation_id=OLD.translation_id;
END;

-- Discover erasable or interrupted lifecycle records from the same portable
-- descriptor the media runner uses, rather than inferring it from an audit.
CREATE TABLE p01_media_lifecycle (
  setting_key TEXT PRIMARY KEY NOT NULL REFERENCES infrastructure_settings(setting_key) ON DELETE CASCADE,
  photo_id TEXT NOT NULL, state TEXT NOT NULL, kind TEXT NOT NULL, resource_id TEXT NOT NULL
) STRICT;
CREATE INDEX p01_media_work ON p01_media_lifecycle(kind,state,resource_id,photo_id) WHERE kind<>'profile' AND state<>'erased';
CREATE INDEX p01_media_frozen ON p01_media_lifecycle(photo_id) WHERE state='frozen';
CREATE VIEW p01_media_source AS
WITH photo AS NOT MATERIALIZED (
  SELECT s.setting_key,
    (SELECT json_extract(f.value,'$[1][1]') FROM json_each(s.value_payload,'$.value[1]') f WHERE json_extract(f.value,'$[0]')='state') AS state,
    json_extract(p.value,'$[1][1]') AS body
  FROM infrastructure_settings s,json_each(s.value_payload,'$.value[1]') p
  WHERE s.setting_key GLOB 'photo-lifecycle:*' AND json_extract(p.value,'$[0]')='photo'
), descriptor AS NOT MATERIALIZED (
  SELECT p.setting_key,p.state,
    (SELECT json_extract(f.value,'$[1][1]') FROM json_each(CASE WHEN json_valid(p.body) THEN p.body END) f WHERE json_extract(f.value,'$[0]')='id') AS photo_id,
    json_extract(ref.value,'$[1][1]') AS business
  FROM photo p,json_each(CASE WHEN json_valid(p.body) THEN p.body END) ref WHERE json_extract(ref.value,'$[0]')='businessRef'
)
SELECT d.setting_key,d.photo_id,d.state,
  (SELECT json_extract(f.value,'$[1][1]') FROM json_each(CASE WHEN json_valid(d.business) THEN d.business END) f WHERE json_extract(f.value,'$[0]')='kind') AS kind,
  (SELECT json_extract(f.value,'$[1][1]') FROM json_each(CASE WHEN json_valid(d.business) THEN d.business END) f WHERE json_extract(f.value,'$[0]')='id') AS resource_id
FROM descriptor d;
INSERT INTO p01_media_lifecycle SELECT * FROM p01_media_source;
CREATE TRIGGER p01_media_lifecycle_insert AFTER INSERT ON infrastructure_settings WHEN NEW.setting_key GLOB 'photo-lifecycle:*' BEGIN
  INSERT INTO p01_media_lifecycle SELECT * FROM p01_media_source WHERE setting_key=NEW.setting_key;
END;
CREATE TRIGGER p01_media_lifecycle_update AFTER UPDATE OF value_payload ON infrastructure_settings WHEN NEW.setting_key GLOB 'photo-lifecycle:*' BEGIN
  DELETE FROM p01_media_lifecycle WHERE setting_key=OLD.setting_key;
  INSERT INTO p01_media_lifecycle SELECT * FROM p01_media_source WHERE setting_key=NEW.setting_key;
END;

CREATE TABLE p01_deadlines (
  job_id TEXT PRIMARY KEY NOT NULL REFERENCES jobs(job_id) ON DELETE CASCADE,
  kind TEXT NOT NULL, deadline INTEGER NOT NULL,
  cycle_index INTEGER, policy_version TEXT, master_id TEXT
) STRICT;
CREATE INDEX p01_due_deadline ON p01_deadlines(deadline,job_id);
CREATE VIEW p01_deadline_source AS
WITH timers AS NOT MATERIALIZED (
  SELECT j.job_id,'publication' AS kind,NULL AS master_id,
    (SELECT json_extract(c.value,'$[1][1]') FROM json_each(json_extract(cycles.value,'$[1][1][#-1]'),'$[1]') c WHERE json_extract(c.value,'$[0]')='index') AS cycle_index,
    (SELECT json_extract(c.value,'$[1]') FROM json_each(json_extract(cycles.value,'$[1][1][#-1]'),'$[1]') c WHERE json_extract(c.value,'$[0]')='countdown') AS timer
  FROM jobs j,json_each(j.job_payload,'$.value[1]') cycles
  WHERE j.state='published' AND json_extract(cycles.value,'$[0]')='cycles'
  UNION ALL
  SELECT j.job_id,'reservation',j.selected_master_id,NULL,
    (SELECT json_extract(f.value,'$[1]') FROM json_each(fin.reservation_payload,'$.value[1]') f WHERE json_extract(f.value,'$[0]')='countdown')
  FROM jobs j JOIN job_financials fin ON fin.job_id=j.job_id WHERE j.state='reserved'
), candidates AS NOT MATERIALIZED (
  SELECT job_id,kind,cycle_index,master_id,
    (SELECT json_extract(f.value,'$[1][1]') FROM json_each(timer,'$[1]') f WHERE json_extract(f.value,'$[0]')='deadline') AS deadline,
    (SELECT json_extract(f.value,'$[1][1]') FROM json_each(timer,'$[1]') f WHERE json_extract(f.value,'$[0]')='policyVersion') AS policy_version
  FROM timers
)
SELECT job_id,kind,deadline,cycle_index,policy_version,master_id FROM candidates WHERE deadline IS NOT NULL;
INSERT INTO p01_deadlines SELECT * FROM p01_deadline_source;
CREATE TRIGGER p01_deadline_jobs_insert AFTER INSERT ON jobs BEGIN
  INSERT INTO p01_deadlines SELECT * FROM p01_deadline_source WHERE job_id=NEW.job_id;
END;
CREATE TRIGGER p01_deadline_jobs_update AFTER UPDATE OF state,job_payload,selected_master_id ON jobs BEGIN
  DELETE FROM p01_deadlines WHERE job_id=NEW.job_id;
  INSERT INTO p01_deadlines SELECT * FROM p01_deadline_source WHERE job_id=NEW.job_id;
END;
CREATE TRIGGER p01_deadline_fin_insert AFTER INSERT ON job_financials BEGIN
  INSERT OR REPLACE INTO p01_deadlines SELECT * FROM p01_deadline_source WHERE job_id=NEW.job_id AND kind='reservation';
END;
CREATE TRIGGER p01_deadline_fin_update AFTER UPDATE OF reservation_payload ON job_financials BEGIN
  DELETE FROM p01_deadlines WHERE job_id=NEW.job_id AND kind='reservation';
  INSERT INTO p01_deadlines SELECT * FROM p01_deadline_source WHERE job_id=NEW.job_id AND kind='reservation';
END;
CREATE TRIGGER p01_deadline_fin_delete AFTER DELETE ON job_financials BEGIN
  DELETE FROM p01_deadlines WHERE job_id=OLD.job_id AND kind='reservation';
END;
