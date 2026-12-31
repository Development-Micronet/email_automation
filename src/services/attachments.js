// Uploaded files: finding them on disk and sending them to the browser safely.
const fs = require('node:fs');
const path = require('node:path');
const { getAttachmentsDir } = require('../db');
const { inferMimeType } = require('./gmailProvider');

// The full path of an uploaded file, or null. Only the name counts, so nothing outside the uploads folder can be reached.
function findAttachment(storedName) {
  const name = path.basename(String(storedName || ''));
  if (!name) return null;
  const fullPath = path.join(getAttachmentsDir(), name);
  return fs.statSync(fullPath, { throwIfNoEntry: false })?.isFile() ? fullPath : null;
}

function sendAttachment(res, fullPath, displayName = path.basename(fullPath)) {
  const mime = inferMimeType(path.basename(fullPath));
  res.attachment(displayName);
  // Only plain images and PDFs may open in the browser; anything else (e.g. .html) is downloaded so it can't run scripts.
  if (/^image\/(png|jpe?g|gif|webp)$/i.test(mime) || mime === 'application/pdf') {
    res.setHeader('Content-Disposition', res.getHeader('Content-Disposition').replace(/^attachment/, 'inline'));
  }
  res.setHeader('Content-Type', mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(path.resolve(fullPath));
}

module.exports = { findAttachment, sendAttachment };
