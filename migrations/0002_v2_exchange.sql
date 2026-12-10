-- MS System v2 - Phase 2 (customers, beneficiaries, transfers, currency exchange)
-- New tables only, prefixed v2_.
CREATE TABLE IF NOT EXISTS v2_counters (co TEXT NOT NULL, k TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (co, k));

CREATE TABLE IF NOT EXISTS v2_customers (
  co TEXT NOT NULL, id TEXT NOT NULL,
  name TEXT NOT NULL, name_en TEXT, nat TEXT, id_type TEXT, id_no TEXT, id_exp TEXT, dob TEXT,
  phone TEXT, addr TEXT, job TEXT, employer TEXT, income TEXT, risk TEXT DEFAULT 'low', note TEXT,
  active INTEGER NOT NULL DEFAULT 1, "by" TEXT, at INTEGER, upd INTEGER,
  PRIMARY KEY (co, id)
);
CREATE INDEX IF NOT EXISTS v2_customers_idno ON v2_customers (co, id_no);
CREATE INDEX IF NOT EXISTS v2_customers_phone ON v2_customers (co, phone);

CREATE TABLE IF NOT EXISTS v2_benes (
  co TEXT NOT NULL, id TEXT NOT NULL, cust TEXT NOT NULL,
  name TEXT NOT NULL, country TEXT, cur TEXT, method TEXT, bank TEXT, acct TEXT, branch TEXT, swift TEXT,
  phone TEXT, relation TEXT, active INTEGER NOT NULL DEFAULT 1, "by" TEXT, at INTEGER,
  PRIMARY KEY (co, id)
);
CREATE INDEX IF NOT EXISTS v2_benes_cust ON v2_benes (co, cust);

CREATE TABLE IF NOT EXISTS v2_transfers (
  co TEXT NOT NULL, id TEXT NOT NULL, no INTEGER NOT NULL,
  cust TEXT NOT NULL, ben TEXT NOT NULL, snap TEXT NOT NULL,   -- JSON snapshot of customer + beneficiary at send time
  agent TEXT, cur TEXT NOT NULL, fc REAL NOT NULL, rate REAL NOT NULL, kwd REAL NOT NULL, fee REAL NOT NULL, total REAL NOT NULL,
  pay TEXT, pay_ref TEXT, purpose TEXT, src TEXT, decl INTEGER NOT NULL DEFAULT 0, override TEXT,
  st TEXT NOT NULL DEFAULT 'done', cby TEXT, cat INTEGER, creason TEXT,
  br TEXT, "by" TEXT, at INTEGER NOT NULL,
  PRIMARY KEY (co, id)
);
CREATE INDEX IF NOT EXISTS v2_transfers_at ON v2_transfers (co, at);
CREATE INDEX IF NOT EXISTS v2_transfers_cust ON v2_transfers (co, cust, at);

CREATE TABLE IF NOT EXISTS v2_fx (
  co TEXT NOT NULL, id TEXT NOT NULL, no INTEGER NOT NULL,
  kind TEXT NOT NULL,                  -- buy (we buy foreign cash) / sell (we sell foreign cash)
  cust TEXT, cname TEXT, cur TEXT NOT NULL, fc REAL NOT NULL, rate REAL NOT NULL, kwd REAL NOT NULL,
  st TEXT NOT NULL DEFAULT 'done', cby TEXT, cat INTEGER, creason TEXT,
  br TEXT, "by" TEXT, at INTEGER NOT NULL,
  PRIMARY KEY (co, id)
);
CREATE INDEX IF NOT EXISTS v2_fx_at ON v2_fx (co, at);
