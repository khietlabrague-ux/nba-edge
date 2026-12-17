// Legacy cloud-history endpoint disabled. The dashboard now uses browser-only history.
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  return res.status(410).json({ error: "Cloud history has been disabled. This endpoint no longer reads or writes Supabase." });
};
