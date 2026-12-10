-- LOCAL ONLY: copies of the existing inbox tables with sample conversations.
CREATE TABLE IF NOT EXISTS ibx_msg (id INTEGER PRIMARY KEY AUTOINCREMENT, co TEXT NOT NULL, cid TEXT NOT NULL, dir TEXT NOT NULL, kind TEXT, txt TEXT, media TEXT, at INTEGER NOT NULL, by TEXT, st TEXT, ext TEXT, err TEXT, sat INTEGER, ref TEXT);
CREATE TABLE IF NOT EXISTS ibx_media (id INTEGER PRIMARY KEY, co TEXT NOT NULL, data TEXT);
CREATE TABLE IF NOT EXISTS ibx_ev (co TEXT NOT NULL, cid TEXT NOT NULL, k TEXT NOT NULL, "by" TEXT, v INTEGER, at INTEGER NOT NULL);
INSERT OR IGNORE INTO kv (k, v) VALUES ('co:1001:ibx:quick', '[{"t":"ترحيب","ar":"أهلاً وسهلاً، كيف نقدر نخدمك؟","g":"cs"},{"t":"أسعار اليوم","ar":"أسعار اليوم متوفرة في الفرع، تفضل بزيارتنا","g":"cs"},{"t":"الحوالة وصلت","ar":"تم تسليم الحوالة للمستفيد، شكراً لتعاملك معنا","g":"cs"}]');
INSERT OR IGNORE INTO kv (k, v) VALUES ('ibx:cfg', '{"sla":15}');
DELETE FROM ibx_conv WHERE co='1001' AND cid='c1';
INSERT OR REPLACE INTO ibx_conv (co,cid,ch,wname,name,phone,last_at,last_txt,last_dir,unread,who,done,ver) VALUES
 ('1001','wa:96555551234','wa','Ahmed','أحمد علي','96555551234',(strftime('%s','now')-600)*1000,'كم سعر الروبية اليوم؟','in',2,NULL,0,0),
 ('1001','wa:96566660000','wa','Sara','','96566660000',(strftime('%s','now')-7200)*1000,'تمام شكراً','out',0,'owner',0,0),
 ('1001','fb:100200300','fb','Mohammed K','Mohammed K','',(strftime('%s','now')-86400)*1000,'Hello, what are your opening hours?','in',1,NULL,0,0),
 ('1001','ig:55554444','ig','kw_user','kw_user','',(strftime('%s','now')-3*86400)*1000,'شكراً','in',0,'owner',1,0);
DELETE FROM ibx_msg WHERE co='1001' AND id BETWEEN 900001 AND 900020;
INSERT INTO ibx_msg (id,co,cid,dir,kind,txt,media,at,"by",st) VALUES
 (900001,'1001','wa:96555551234','in','text','السلام عليكم',NULL,(strftime('%s','now')-900)*1000,NULL,'ok'),
 (900002,'1001','wa:96555551234','out','text','وعليكم السلام، أهلاً بك',NULL,(strftime('%s','now')-840)*1000,'📱 Phone','ok'),
 (900003,'1001','wa:96555551234','in','image','صورة الإيصال','{"mime":"image/png","name":"receipt.png"}',(strftime('%s','now')-700)*1000,NULL,'ok'),
 (900004,'1001','wa:96555551234','in','text','كم سعر الروبية اليوم؟',NULL,(strftime('%s','now')-600)*1000,NULL,'ok'),
 (900005,'1001','wa:96566660000','in','text','هل وصلت الحوالة؟',NULL,(strftime('%s','now')-7300)*1000,NULL,'ok'),
 (900006,'1001','wa:96566660000','out','text','نعم وصلت للمستفيد',NULL,(strftime('%s','now')-7250)*1000,'Admin','ok'),
 (900007,'1001','wa:96566660000','in','text','تمام شكراً',NULL,(strftime('%s','now')-7200)*1000,NULL,'ok'),
 (900008,'1001','fb:100200300','in','text','Hello, what are your opening hours?',NULL,(strftime('%s','now')-86400)*1000,NULL,'ok'),
 (900009,'1001','ig:55554444','in','text','شكراً',NULL,(strftime('%s','now')-3*86400)*1000,NULL,'ok');
INSERT OR REPLACE INTO ibx_media (id,co,data) VALUES (900003,'1001','data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAHgAAABGCAIAAACIdsdYAAAAzElEQVR4nO3QsQlCURQFwVeDtVqGdRqbmNvBx+hy/zJw0oXDnPf3c7HH63kx7f/tuePpO7agQbda0KBbLWjQrRY06FZ7dt7qtaBBt1rQoFstaNCtFjToVgt6CnrnrV4LGnSrBQ261YIG3WpBg261oKegd97qtaBBt1rQoFstaNCtFjToVgt6CnrnrV4LGnSrBQ261YIG3WpBg261oKegd97qtaBBt1rQoFstaNCtFjToVgt6CnrnrV4LGnSrBQ261YIG3WpBg261oIfaH2pqZXp41Ev9AAAAAElFTkSuQmCC');
