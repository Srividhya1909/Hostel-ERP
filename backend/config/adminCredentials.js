const fs = require("fs");
const path = require("path");
const bcrypt = require("bcrypt");

/* ============================================================
   adminCredentials.js
   ONE shared, static admin login for the whole Admin Portal.

   Anyone on the hostel admin desk signs in with the same
   username and password — there is no admin registration
   page any more, so this account is what opens the portal.

   The initial username and email are fixed for the single Admin
   account. The initial password is stored as a bcrypt hash.
   Password recovery stores a bcrypt hash override in the ignored
   database folder; that hash takes precedence afterward.

   NOTE: a single shared password means every action is recorded
   against the same identity, and the credential cannot be
   revoked per person. That is fine for a college demo; for real
   deployment use one account per administrator.
   ============================================================ */

const INITIAL_ADMIN_PASSWORD_HASH = "$2b$10$VqsTOCGY0WArnbxudTmASO713PRfPO1HxAAAcnYFg8vwYPOrFZPJS";
const STATIC_ADMIN = {
  admin_id: "admin",
  full_name: 'Hostel Administrator',
  designation: 'Administrator',
  shift: 'General',
  email: 'patmapriyaadhiraj@gmail.com',
  phone_no: '-',
  status: 'Active'
};

const passwordOverrideFile = path.join(__dirname, "../database/admin_password_override.json");

/* The record handed to the rest of the app — never includes the password. */
function staticAdminRecord() {
  return { ...STATIC_ADMIN };
}

/* True when the given id/username is the shared admin account. */
function isStaticAdminId(identifier) {
  const id = String(identifier || '').trim().toLowerCase();
  return id === STATIC_ADMIN.admin_id.toLowerCase() ||
         id === STATIC_ADMIN.email.toLowerCase();
}

/* True when both the username and the password match. */
function checkStaticAdmin(identifier, password) {
  if (!isStaticAdminId(identifier)) {
    return false;
  }
  const passwordHash = getStaticAdminPasswordHash();
  return bcrypt.compareSync(String(password || ''), passwordHash);
}

function getStaticAdminPasswordHash() {
  if (!fs.existsSync(passwordOverrideFile)) {
    return INITIAL_ADMIN_PASSWORD_HASH;
  }

  const stored = JSON.parse(fs.readFileSync(passwordOverrideFile, "utf8"));
  if (!stored.password_hash) {
    throw new Error("Admin password override is missing its password hash.");
  }
  return stored.password_hash;
}

async function verifyStaticAdminPassword(identifier, password) {
  if (!isStaticAdminId(identifier)) {
    return false;
  }
  return bcrypt.compare(String(password || ""), getStaticAdminPasswordHash());
}

function saveStaticAdminPasswordHash(passwordHash) {
  const directory = path.dirname(passwordOverrideFile);
  fs.mkdirSync(directory, { recursive: true });
  const temporaryFile = `${passwordOverrideFile}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporaryFile, JSON.stringify({
      password_hash: passwordHash,
      updated_at: new Date().toISOString()
    }, null, 2), "utf8");
    fs.renameSync(temporaryFile, passwordOverrideFile);
  } finally {
    if (fs.existsSync(temporaryFile)) {
      fs.unlinkSync(temporaryFile);
    }
  }
}

module.exports = {
  STATIC_ADMIN,
  staticAdminRecord,
  isStaticAdminId,
  checkStaticAdmin,
  verifyStaticAdminPassword,
  saveStaticAdminPasswordHash
};
