'use strict';
/**
 * Encrypted SQLite data layer.
 *
 * Storage strategy:
 *  - The whole database is an in-memory SQLite instance powered by sql.js (SQLite
 *    compiled to WebAssembly) — no native modules, so the app cross-builds to a
 *    Windows .exe with zero compilation headaches.
 *  - On every write the database is exported to bytes, encrypted with
 *    AES-256-GCM, and written to disk (vineland.db.enc).
 *  - The encryption key is derived from the psychologist's password with scrypt.
 *    The password is never stored; a small "verifier" blob proves the password
 *    is correct on login.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const initSqlJs = require('sql.js');

const ITER = { N: 16384, r: 8, p: 1, keylen: 32 };

class DB {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.dbPath = path.join(dataDir, 'vineland.db.enc');
    this.metaPath = path.join(dataDir, 'vineland.meta.json');
    this.SQL = null;
    this.db = null;       // sql.js Database
    this.key = null;      // Buffer (derived from password)
    fs.mkdirSync(dataDir, { recursive: true });
  }

  async _ensureSql() {
    if (this.SQL) return;
    const wasmPath = require.resolve('sql.js/dist/sql-wasm.wasm');
    this.SQL = await initSqlJs({ locateFile: () => wasmPath });
  }

  isInitialized() {
    return fs.existsSync(this.metaPath);
  }

  _deriveKey(password, salt) {
    return crypto.scryptSync(password, salt, ITER.keylen, {
      N: ITER.N, r: ITER.r, p: ITER.p, maxmem: 64 * 1024 * 1024,
    });
  }

  _encrypt(buf) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([cipher.update(buf), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, enc]); // iv(12) | tag(16) | data
  }

  _decrypt(blob) {
    const iv = blob.subarray(0, 12);
    const tag = blob.subarray(12, 28);
    const data = blob.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]);
  }

  /** Create the very first account. Returns true on success. */
  async createAccount(username, password) {
    await this._ensureSql();
    if (this.isInitialized()) throw new Error('ACCOUNT_EXISTS');

    const salt = crypto.randomBytes(16);
    this.key = this._deriveKey(password, salt);

    this.db = new this.SQL.Database();
    this._createSchema();
    this.db.run(
      `INSERT INTO app_user (username, created_at) VALUES (?, ?)`,
      [username, new Date().toISOString()]
    );

    // verifier: encrypt a known token so we can validate the password later
    const verifier = this._encrypt(Buffer.from('VINELAND-OK'));
    fs.writeFileSync(this.metaPath, JSON.stringify({
      salt: salt.toString('base64'),
      verifier: verifier.toString('base64'),
      username,
    }, null, 2));

    this._persist();
    return true;
  }

  /** Log in with a password. Returns the username on success, throws otherwise. */
  async login(password) {
    await this._ensureSql();
    if (!this.isInitialized()) throw new Error('NO_ACCOUNT');
    const meta = JSON.parse(fs.readFileSync(this.metaPath, 'utf8'));
    const salt = Buffer.from(meta.salt, 'base64');
    this.key = this._deriveKey(password, salt);

    // validate password against verifier
    try {
      const token = this._decrypt(Buffer.from(meta.verifier, 'base64')).toString();
      if (token !== 'VINELAND-OK') throw new Error('bad');
    } catch (e) {
      this.key = null;
      throw new Error('WRONG_PASSWORD');
    }

    // load + decrypt the database (or create empty if file missing)
    if (fs.existsSync(this.dbPath)) {
      const enc = fs.readFileSync(this.dbPath);
      const bytes = this._decrypt(enc);
      this.db = new this.SQL.Database(new Uint8Array(bytes));
    } else {
      this.db = new this.SQL.Database();
    }
    this._createSchema(); // idempotent (IF NOT EXISTS)
    return meta.username;
  }

  isUnlocked() {
    return !!(this.db && this.key);
  }

  lock() {
    if (this.db) { try { this.db.close(); } catch (_) {} }
    this.db = null;
    this.key = null;
  }

  _persist() {
    const data = Buffer.from(this.db.export());
    const enc = this._encrypt(data);
    const tmp = this.dbPath + '.tmp';
    fs.writeFileSync(tmp, enc);
    fs.renameSync(tmp, this.dbPath); // atomic-ish write
  }

  _createSchema() {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS app_user (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS patient (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        full_name TEXT NOT NULL,
        national_id TEXT,
        gender TEXT,
        dob TEXT,
        guardian_name TEXT,
        contact TEXT,
        diagnosis TEXT,
        notes TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS assessment_session (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        patient_id INTEGER NOT NULL,
        examiner_name TEXT,
        session_date TEXT,
        status TEXT DEFAULT 'open',
        notes TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (patient_id) REFERENCES patient(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS scale_result (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id INTEGER NOT NULL,
        patient_id INTEGER NOT NULL,
        scale_key TEXT NOT NULL,
        scale_name TEXT,
        age_category TEXT,
        chrono_age_years INTEGER,
        chrono_age_months INTEGER,
        raw_total REAL,
        standard_score REAL,
        stanine REAL,
        age_equivalent TEXT,
        level_label TEXT,
        result_json TEXT,
        items_json TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES assessment_session(id) ON DELETE CASCADE,
        FOREIGN KEY (patient_id) REFERENCES patient(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS final_report (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id INTEGER NOT NULL,
        patient_id INTEGER NOT NULL,
        report_html TEXT,
        report_text TEXT,
        generated_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES assessment_session(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_session_patient ON assessment_session(patient_id);
      CREATE INDEX IF NOT EXISTS idx_result_patient ON scale_result(patient_id);
      CREATE INDEX IF NOT EXISTS idx_result_session ON scale_result(session_id);
      CREATE INDEX IF NOT EXISTS idx_result_scale ON scale_result(scale_key);
    `);
  }

  // ---- generic helpers ----
  _all(sql, params = []) {
    const stmt = this.db.prepare(sql);
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    return rows;
  }

  _run(sql, params = []) {
    this.db.run(sql, params);
    // capture the id BEFORE export() — export resets last_insert_rowid()
    const r = this._all('SELECT last_insert_rowid() AS id');
    this._persist();
    return r[0] ? r[0].id : null;
  }

  // ---- Patients ----
  listPatients(search = '') {
    const like = `%${search}%`;
    return this._all(
      `SELECT p.*,
              (SELECT COUNT(*) FROM assessment_session s WHERE s.patient_id = p.id) AS sessions_count,
              (SELECT MAX(s.session_date) FROM assessment_session s WHERE s.patient_id = p.id) AS last_session
       FROM patient p
       WHERE (?1 = '' OR p.full_name LIKE ?2 OR IFNULL(p.national_id,'') LIKE ?2)
       ORDER BY p.updated_at DESC`,
      [search, like]
    );
  }

  getPatient(id) {
    const r = this._all(`SELECT * FROM patient WHERE id = ?`, [id]);
    return r[0] || null;
  }

  addPatient(p) {
    const now = new Date().toISOString();
    return this._run(
      `INSERT INTO patient (full_name, national_id, gender, dob, guardian_name, contact, diagnosis, notes, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [p.full_name, p.national_id || null, p.gender || null, p.dob || null,
       p.guardian_name || null, p.contact || null, p.diagnosis || null, p.notes || null, now, now]
    );
  }

  updatePatient(id, p) {
    const now = new Date().toISOString();
    this._run(
      `UPDATE patient SET full_name=?, national_id=?, gender=?, dob=?, guardian_name=?, contact=?, diagnosis=?, notes=?, updated_at=?
       WHERE id=?`,
      [p.full_name, p.national_id || null, p.gender || null, p.dob || null,
       p.guardian_name || null, p.contact || null, p.diagnosis || null, p.notes || null, now, id]
    );
    return true;
  }

  deletePatient(id) {
    this.db.run(`DELETE FROM scale_result WHERE patient_id=?`, [id]);
    this.db.run(`DELETE FROM final_report WHERE patient_id=?`, [id]);
    this.db.run(`DELETE FROM assessment_session WHERE patient_id=?`, [id]);
    this._run(`DELETE FROM patient WHERE id=?`, [id]);
    return true;
  }

  // ---- Sessions ----
  createSession(patientId, examiner, sessionDate) {
    return this._run(
      `INSERT INTO assessment_session (patient_id, examiner_name, session_date, status, created_at)
       VALUES (?,?,?,?,?)`,
      [patientId, examiner || null, sessionDate || new Date().toISOString().slice(0, 10), 'open', new Date().toISOString()]
    );
  }

  listSessions(patientId) {
    return this._all(
      `SELECT s.*,
              (SELECT COUNT(*) FROM scale_result r WHERE r.session_id = s.id) AS scales_count
       FROM assessment_session s WHERE s.patient_id = ? ORDER BY s.session_date DESC, s.id DESC`,
      [patientId]
    );
  }

  // ---- Scale results ----
  saveScaleResult(r) {
    // replace existing result of the same scale within the same session
    this.db.run(`DELETE FROM scale_result WHERE session_id=? AND scale_key=?`,
      [r.session_id, r.scale_key]);
    return this._run(
      `INSERT INTO scale_result
        (session_id, patient_id, scale_key, scale_name, age_category, chrono_age_years, chrono_age_months,
         raw_total, standard_score, stanine, age_equivalent, level_label, result_json, items_json, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [r.session_id, r.patient_id, r.scale_key, r.scale_name || null, r.age_category || null,
       r.chrono_age_years ?? null, r.chrono_age_months ?? null, r.raw_total ?? null,
       r.standard_score ?? null, r.stanine ?? null, r.age_equivalent || null, r.level_label || null,
       JSON.stringify(r.result_json || {}), JSON.stringify(r.items_json || []), new Date().toISOString()]
    );
  }

  resultsForSession(sessionId) {
    return this._all(`SELECT * FROM scale_result WHERE session_id=? ORDER BY id`, [sessionId]);
  }

  resultsForPatient(patientId) {
    return this._all(
      `SELECT r.*, s.session_date FROM scale_result r
       JOIN assessment_session s ON s.id = r.session_id
       WHERE r.patient_id=? ORDER BY s.session_date, r.id`,
      [patientId]
    );
  }

  saveFinalReport(sessionId, patientId, html, text) {
    this.db.run(`DELETE FROM final_report WHERE session_id=?`, [sessionId]);
    return this._run(
      `INSERT INTO final_report (session_id, patient_id, report_html, report_text, generated_at)
       VALUES (?,?,?,?,?)`,
      [sessionId, patientId, html || '', text || '', new Date().toISOString()]
    );
  }

  getFinalReport(sessionId) {
    const r = this._all(`SELECT * FROM final_report WHERE session_id=?`, [sessionId]);
    return r[0] || null;
  }

  // ---- Analytics ----
  stats() {
    const patients = this._all(`SELECT COUNT(*) AS c FROM patient`)[0].c;
    const sessions = this._all(`SELECT COUNT(*) AS c FROM assessment_session`)[0].c;
    const results = this._all(`SELECT COUNT(*) AS c FROM scale_result`)[0].c;
    const byScale = this._all(
      `SELECT scale_key, COUNT(*) AS c, ROUND(AVG(standard_score),1) AS avg_ss
       FROM scale_result WHERE standard_score IS NOT NULL GROUP BY scale_key`);
    const recent = this._all(
      `SELECT r.scale_name, r.standard_score, r.created_at, p.full_name
       FROM scale_result r JOIN patient p ON p.id = r.patient_id
       ORDER BY r.created_at DESC LIMIT 8`);
    const genderDist = this._all(
      `SELECT IFNULL(gender,'غير محدد') AS gender, COUNT(*) AS c FROM patient GROUP BY gender`);
    return { patients, sessions, results, byScale, recent, genderDist };
  }

  exportDecrypted(targetPath) {
    const data = Buffer.from(this.db.export());
    fs.writeFileSync(targetPath, data); // plain .sqlite for external backup
    return targetPath;
  }
}

module.exports = { DB };
