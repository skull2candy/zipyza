export async function writeAudit(
  connection,
  actor,
  section,
  recordId,
  action,
  before,
  after,
) {
  await connection.query(
    "INSERT INTO zipyza_app.audit(actor_id,actor,section,record_id,action,before_data,after_data) VALUES($1,$2,$3,$4,$5,$6,$7)",
    [
      actor.id,
      actor.name,
      section,
      recordId,
      action,
      before == null ? null : JSON.stringify(before),
      after == null ? null : JSON.stringify(after),
    ],
  );
}

export async function auditHistory(db) {
  const { rows } = await db.query(
    "SELECT id::text, at, actor, actor_id, section, record_id, action, before_data, after_data FROM zipyza_app.audit ORDER BY id DESC LIMIT 1000",
  );
  return rows;
}
