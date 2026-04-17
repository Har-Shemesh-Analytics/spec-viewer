// slugify(text) -> string. Caller must pass plain text; this does not strip HTML.
function slugify(text) {
  const slug = String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'section';
}

module.exports = slugify;
