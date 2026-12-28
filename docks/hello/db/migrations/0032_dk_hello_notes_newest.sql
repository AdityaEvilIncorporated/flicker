-- Lists read newest first, one page at a time.
CREATE INDEX dk_hello_notes_newest ON dk_hello_notes (tenant_id, created_at DESC, id DESC);
