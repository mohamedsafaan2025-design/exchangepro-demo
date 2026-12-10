-- MS System v2 - Phase 4: link inbox conversations to v2 customers (new table only)
CREATE TABLE IF NOT EXISTS v2_ibx_link (co TEXT NOT NULL, cid TEXT NOT NULL, cust TEXT NOT NULL, "by" TEXT, at INTEGER, PRIMARY KEY (co, cid));
CREATE INDEX IF NOT EXISTS v2_ibx_link_cust ON v2_ibx_link (co, cust);
