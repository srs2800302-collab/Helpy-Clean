CREATE TABLE chat_content_purges (
 chat_id TEXT PRIMARY KEY REFERENCES chat_threads(chat_id), job_id TEXT NOT NULL REFERENCES jobs(job_id),
 selected_chat_id TEXT NOT NULL REFERENCES chat_threads(chat_id), assignment_event_id TEXT NOT NULL REFERENCES domain_events(event_id),
 at INTEGER NOT NULL, message_ids_json TEXT NOT NULL CHECK(json_valid(message_ids_json) AND json_type(message_ids_json)='array'),
 archive_reference TEXT, restrictions_payload TEXT NOT NULL, CHECK(chat_id<>selected_chat_id)
) STRICT;
CREATE TRIGGER chat_purges_no_update BEFORE UPDATE ON chat_content_purges BEGIN SELECT RAISE(ABORT,'immutable communication purge'); END;
CREATE TRIGGER chat_purges_no_delete BEFORE DELETE ON chat_content_purges BEGIN SELECT RAISE(ABORT,'immutable communication purge'); END;
CREATE TRIGGER chat_purges_assignment BEFORE INSERT ON chat_content_purges
WHEN NOT EXISTS (
 SELECT 1 FROM jobs j JOIN chat_threads t ON t.job_id=j.job_id JOIN domain_events e ON e.event_id=NEW.assignment_event_id
 WHERE j.job_id=NEW.job_id AND j.selected_chat_id=NEW.selected_chat_id AND t.chat_id=NEW.chat_id AND t.mode='closed'
 AND e.type='master_assigned' AND e.subject_id=j.job_id AND e.at<=NEW.at
) BEGIN SELECT RAISE(ABORT,'unconfirmed communication purge'); END;

-- The append-only guard remains in force. Its only exception replaces the
-- original text with a null tombstone after a confirmed assignment/purge fact.
DROP TRIGGER events_no_update;
CREATE TRIGGER events_no_update BEFORE UPDATE ON domain_events
WHEN COALESCE((
 OLD.type='operation:message' AND NEW.event_id IS OLD.event_id AND NEW.event_sequence IS OLD.event_sequence
 AND NEW.operation_id IS OLD.operation_id AND NEW.type IS OLD.type AND NEW.subject_id IS OLD.subject_id
 AND NEW.actor_id IS OLD.actor_id AND NEW.actor_role IS OLD.actor_role AND NEW.at IS OLD.at
 AND NEW.recipients_payload IS OLD.recipients_payload AND NEW.roles_payload IS OLD.roles_payload
 AND NEW.facts_payload IS OLD.facts_payload AND NEW.context_payload IS OLD.context_payload
 AND NEW.timers_payload IS OLD.timers_payload AND NEW.retentions_payload IS OLD.retentions_payload AND NEW.policy_version IS OLD.policy_version
 AND json_extract(OLD.proof_payload,'$.value[1][0][1][1]')='message'
 AND EXISTS (
   SELECT 1 FROM json_tree(OLD.proof_payload) n WHERE n.type='array'
   AND CASE WHEN n.type='array' THEN json_extract(n.value,'$[0]') END='original'
   AND json_extract(n.value,'$[1][0]')='string'
   AND json_replace(OLD.proof_payload,n.fullkey||'[1]',json('["null"]'))=NEW.proof_payload
 )
 AND EXISTS (
   SELECT 1 FROM chat_content_purges p, json_each(p.message_ids_json) m
   WHERE m.value=(SELECT json_extract(n.value,'$[1][1]') FROM json_tree(OLD.proof_payload) n
     WHERE CASE WHEN n.type='array' THEN json_extract(n.value,'$[0]') END='id')
   AND p.chat_id=(SELECT json_extract(n.value,'$[1][1]') FROM json_tree(OLD.proof_payload) n
     WHERE CASE WHEN n.type='array' THEN json_extract(n.value,'$[0]') END='chatId')
 )
),0)=0 BEGIN SELECT RAISE(ABORT,'immutable event'); END;
