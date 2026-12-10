-- LOCAL ONLY: copies of the existing HR tables (same columns as the online database) with sample data.
CREATE TABLE IF NOT EXISTS stf_att (co TEXT NOT NULL, id TEXT NOT NULL, e TEXT NOT NULL, br TEXT, d TEXT NOT NULL, t INTEGER NOT NULL, k TEXT NOT NULL, how TEXT, lat REAL, lng REAL, dist INTEGER, pic INTEGER DEFAULT 0, "by" TEXT, n TEXT, PRIMARY KEY (co, id));
CREATE TABLE IF NOT EXISTS stf_attm (co TEXT NOT NULL, e TEXT NOT NULL, d TEXT NOT NULL, st TEXT, n TEXT, "by" TEXT, at INTEGER, PRIMARY KEY (co, e, d));
CREATE TABLE IF NOT EXISTS stf_day (co TEXT NOT NULL, br TEXT NOT NULL, d TEXT NOT NULL, v TEXT NOT NULL, "by" TEXT, at INTEGER, PRIMARY KEY (co, br, d));
CREATE TABLE IF NOT EXISTS stf_pay (co TEXT NOT NULL, e TEXT NOT NULL, v TEXT, "by" TEXT, at INTEGER, PRIMARY KEY (co, e));
CREATE TABLE IF NOT EXISTS stf_prof (co TEXT NOT NULL, e TEXT NOT NULL, v TEXT, "by" TEXT, at INTEGER, PRIMARY KEY (co, e));
CREATE TABLE IF NOT EXISTS stf_doc (co TEXT NOT NULL, id TEXT NOT NULL, e TEXT NOT NULL, name TEXT, exp TEXT, mime TEXT, size INTEGER, data TEXT, "by" TEXT, at INTEGER, PRIMARY KEY (co, id));
CREATE TABLE IF NOT EXISTS stf_hist (co TEXT NOT NULL, id TEXT NOT NULL, e TEXT NOT NULL, at INTEGER, k TEXT, a TEXT, b TEXT, "by" TEXT, PRIMARY KEY (co, id));
CREATE TABLE IF NOT EXISTS stf_perf (co TEXT NOT NULL, e TEXT NOT NULL, m TEXT NOT NULL, trx REAL, tgt REAL, inc REAL, "by" TEXT, at INTEGER, PRIMARY KEY (co, e, m));
CREATE TABLE IF NOT EXISTS hr_leave (co TEXT NOT NULL, id TEXT NOT NULL, e TEXT NOT NULL, k TEXT NOT NULL, d1 TEXT NOT NULL, d2 TEXT NOT NULL, days REAL, st TEXT, n TEXT, src TEXT, "by" TEXT, at INTEGER, dby TEXT, dat INTEGER, dn TEXT, ap TEXT, PRIMARY KEY (co, id));
CREATE TABLE IF NOT EXISTS hr_bal (co TEXT NOT NULL, e TEXT NOT NULL, v TEXT, "by" TEXT, at INTEGER, PRIMARY KEY (co, e));
CREATE TABLE IF NOT EXISTS hr_ereq (co TEXT NOT NULL, id TEXT NOT NULL, e TEXT NOT NULL, k TEXT NOT NULL, v TEXT, st TEXT, at INTEGER, dby TEXT, dat INTEGER, dn TEXT, PRIMARY KEY (co, id));
CREATE TABLE IF NOT EXISTS hr_adj (co TEXT NOT NULL, id TEXT NOT NULL, e TEXT NOT NULL, m TEXT NOT NULL, k TEXT NOT NULL, amt REAL, n TEXT, "by" TEXT, at INTEGER, PRIMARY KEY (co, id));
CREATE TABLE IF NOT EXISTS hr_loan (co TEXT NOT NULL, id TEXT NOT NULL, e TEXT NOT NULL, amt REAL, inst REAL, m1 TEXT, stop TEXT, n TEXT, "by" TEXT, at INTEGER, PRIMARY KEY (co, id));
CREATE TABLE IF NOT EXISTS hr_ot (co TEXT NOT NULL, id TEXT NOT NULL, e TEXT NOT NULL, d TEXT NOT NULL, h REAL, k TEXT, n TEXT, "by" TEXT, at INTEGER, PRIMARY KEY (co, id));
CREATE TABLE IF NOT EXISTS hr_payrun (co TEXT NOT NULL, m TEXT NOT NULL, v TEXT, "by" TEXT, at INTEGER, PRIMARY KEY (co, m));

INSERT OR IGNORE INTO kv (k, v) VALUES ('co:1001:branches', '[{"id":"b1000001","name":"الفرع الرئيسي","country":"KW","on":true},{"id":"b1000002","name":"فرع السالمية","country":"KW","on":true}]');
DELETE FROM stf_emp WHERE co='1001' AND id IN ('e1','e2');
INSERT OR IGNORE INTO stf_emp (co,id,code,name,br,job,phone,act,ord,at) VALUES
 ('1001','a000000001','1001','موظف تجريبي أ','b1000001','Teller','+96550000001',1,1,0),
 ('1001','a000000002','1002','موظف تجريبي ب','b1000001','Teller','+96550000002',1,2,0),
 ('1001','a000000003','1003','موظف تجريبي ج','b1000001','BI','+96550000003',1,3,0),
 ('1001','a000000004','1004','موظف تجريبي د','b1000002','Teller','+96550000004',1,1,0),
 ('1001','a000000005','1005','موظف تجريبي هـ','b1000002','Driver','+96550000005',1,2,0);
INSERT OR IGNORE INTO stf_prof (co,e,v) VALUES
 ('1001','a000000001','{"nat":"الهند","civil":"280000000001","civilExp":"2027-01-15","join":"2022-03-01"}'),
 ('1001','a000000002','{"nat":"مصر","civil":"280000000002","civilExp":"2028-06-30","passportExp":"2026-12-20","join":"2023-07-10"}');
INSERT OR IGNORE INTO stf_pay (co,e,v) VALUES
 ('1001','a000000001','{"basic":350,"housing":50,"transport":25,"other":0,"method":"bank","bank":"NBK","iban":"KW00NBOK0000000000000000000001"}'),
 ('1001','a000000002','{"basic":300,"housing":40,"transport":20,"other":0,"method":"bank","bank":"KFH","iban":"KW00KFHO0000000000000000000002"}'),
 ('1001','a000000003','{"basic":500,"housing":75,"transport":25,"other":10,"method":"bank","bank":"NBK","iban":"KW00NBOK0000000000000000000003"}'),
 ('1001','a000000004','{"basic":280,"housing":40,"transport":20,"other":0,"method":"cash"}');
-- today's schedule + punches (Kuwait time = UTC+3)
INSERT OR REPLACE INTO stf_day (co,br,d,v) VALUES
 ('1001','b1000001',date('now','+3 hours'),'{"from":"09:00","to":"22:00","rows":[{"e":"a000000001","s":[["09:00","17:00","w"]],"n":""},{"e":"a000000002","s":[["09:00","17:00","w"]],"n":""},{"e":"a000000003","s":[["14:00","22:00","w"]],"n":""}],"keys":[],"note":""}'),
 ('1001','b1000002',date('now','+3 hours'),'{"from":"09:00","to":"22:00","rows":[{"e":"a000000004","s":[["09:00","17:00","w"]],"n":""},{"e":"a000000005","s":[],"n":""}],"keys":[],"note":""}');
INSERT OR IGNORE INTO stf_att (co,id,e,br,d,t,k,how,dist) VALUES
 ('1001','p1','a000000001','b1000001',date('now','+3 hours'),(strftime('%s',date('now','+3 hours'))+ 5*3600+55*60)*1000,'in','phone',12),
 ('1001','p2','a000000002','b1000001',date('now','+3 hours'),(strftime('%s',date('now','+3 hours'))+ 6*3600+25*60)*1000,'in','phone',30),
 ('1001','p3','a000000004','b1000002',date('now','+3 hours'),(strftime('%s',date('now','+3 hours'))+ 6*3600+2*60)*1000,'in','phone',8);
INSERT OR IGNORE INTO hr_leave (co,id,e,k,d1,d2,days,st,n,src,"by",at) VALUES
 ('1001','l1','a000000003','annual',date('now','+3 hours','+5 days'),date('now','+3 hours','+9 days'),5,'pend','سفر','emp','موظف تجريبي ج',0);
INSERT OR IGNORE INTO hr_ereq (co,id,e,k,v,st,at) VALUES ('1001','r1','a000000002','perm','{"d":"2026-12-11","from":"10:00","to":"12:00","n":"موعد"}','',0);
INSERT OR IGNORE INTO stf_perf (co,e,m,trx,tgt,inc) VALUES ('1001','a000000001',strftime('%Y-%m',date('now','+3 hours')),820,750,30);
