/**
 * Template engine for extracting {{variable}} placeholders and rendering
 * personalized email subjects and HTML/text bodies safely.
 */

const VAR_REGEX = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

function extractVariables(...texts) {
  const found = new Set();
  for (const text of texts) {
    if (!text || typeof text !== 'string') continue;
    VAR_REGEX.lastIndex = 0;
    let match;
    while ((match = VAR_REGEX.exec(text)) !== null) {
      found.add(match[1]);
    }
  }
  return Array.from(found);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderText(templateStr, variables = {}, options = {}) {
  if (!templateStr || typeof templateStr !== 'string') return '';
  const { escapeValues = false, fallbackEmpty = true } = options;

  return templateStr.replace(VAR_REGEX, (fullMatch, key) => {
    let val = variables[key];
    if (val === undefined || val === null || val === '') {
      if (key === 'first_name' && variables.name) {
        val = String(variables.name).trim().split(/\s+/)[0];
      } else {
        return fallbackEmpty ? '' : fullMatch;
      }
    }
    const strVal = String(val);
    return escapeValues ? escapeHtml(strVal) : strVal;
  });
}

function htmlToPlainText(html) {
  if (!html || typeof html !== 'string') return '';
  return html
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<\/li>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function renderTemplate({ subject, bodyHtml, bodyText }, variables = {}, defaults = {}) {
  const merged = {
    ...defaults,
    ...variables
  };

  if (!merged.first_name && merged.name) {
    merged.first_name = String(merged.name).trim().split(/\s+/)[0];
  }

  const renderedSubject = renderText(subject || '', merged, { escapeValues: false });
  const renderedHtml = renderText(bodyHtml || '', merged, { escapeValues: true });
  const renderedText = bodyText
    ? renderText(bodyText, merged, { escapeValues: false })
    : htmlToPlainText(renderedHtml);

  return {
    subject: renderedSubject,
    html: renderedHtml,
    text: renderedText
  };
}

module.exports = {
  extractVariables,
  renderText,
  renderTemplate,
  htmlToPlainText
};
