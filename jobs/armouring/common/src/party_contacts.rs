//! A party's contact numbers and emails: party_name (each way a party is written -> its key) and party_contact (one row
//! per number or email of a party), made from what is typed on its enquiries and from the WhatsApp contact master.
//! Rewritten from armouring-dashboard (1bc8bba) lib/tender/party-contacts.ts (refreshPartyContacts, PHONE_SPLIT),
//! lib/tables/utility.ts (UTIL_KEY) and lib/tables/person-name.ts (personName, NOT_NAMES). The SQL is theirs word for
//! word: each template below is the old template literal with its `\\` read as `\`, and its `${...}` filled the same way.
//! The caller prints its own error: the old callers print different lines.

use anyhow::Result;
use job_base::Db;

/// One number per entry of a typed "Contact No" (several are typed with a comma, a slash or a new line).
pub const PHONE_SPLIT: &str = r"[,;/\n]+|\s{3,}";

/// UTIL_KEY: a utility name reduced for matching, as SQL.
pub fn util_key(col: &str) -> String {
    r"btrim(regexp_replace(regexp_replace(regexp_replace(lower(coalesce(${col}, '')), '\([^)]*\)', ' ', 'g'), '[^a-z0-9 ]', ' ', 'g'), '\m(ltd|limited|pvt|private|co|company|the)\M|\s+', ' ', 'g'))".replace("${col}", col)
}

const NOT_NAMES: &str = "dom doms deptt dept int gmd gem abn mr mrs ms da epc ltd pvt limited private llp opc india and of the for company corporation group agency agencies agent
  lnt lt larsen toubro tbea dvvnl nbpdcl wbsedcl kseb ksebl pgcil msedcl getco mpjnm jseb tpsodl rvnl pdcl sbpdcl kpil meil bhel ircon nhai rdso jv sail polycab lumino
  purchase purchases purchasedepartment managerpurchase procurement procure manager mgr asst assistant associate senior sr jr dy deputy head hod director dir chief cpo cfo ceo coo md gm agm dgm cgm avp vp svp president ed osd cmd ae je sdo sse ce owner executive officer engineer engg eng engineering coordinator coordination incharge person key dealer consignee contractor contract contracts sales marketing proprietor
  department division div site store stores project projects proj tender tenders tendering supply chain management scm mmd mm finance fin accounts technical mechanical mech electromechanical electro electrical electricals elec ele materials material civil water rural urban irrigation valve valves railway railways rly power distribution commercial office cluster hq ho desk cable cables signalling new old execution planning quality inspection factory evaluation approval vendor list location flexible complaint delivery order finalisation section sbu iwsbu wssbu wwbu bg bd ac acs cond system solution solutions security industrial infra infrastructure infrastructures infratech infraspace construction constructions constr const enterprise enterprises service services technologies developers oil gas export spec gl tl di dms cs
  noida delhi gurgaon gurgao mumbai pune nagpur nasik nashik kolkata kolkotta durgapur hyderabad hyd chennai bangalore banglore bengaluru telangana ranchi doranda patna bihar jharkhand jaipur ajmer kota ahmedabad vadodara lucknow kanpur jhansi prayagraj mainpuri jabalpur bilaspur raipur punjab haryana rajasthan gujarat orissa odisha cuttack bhubaneswar bhubaneshwar balasore puri koraput malkangiri athamalik dholpur guwahati jorhat shillong itanagar arunachal manipur mizoram rangia assam mp up ap ner tirupati tirupti worli dubai uae africa south north east west kenya nepal bhutan afghan saarc faridabad vadod khammam
  acpl kcpl hld dsp rmd vtl bpcl umpesl tpcodl tpnodl ddl mmj rdss jmc oadr exim ent mes hr motor proc samudhra sector township electronics hitech bijlee general issue srexecutive srmanager asstmanager srgm cc dm is exp limi viral videos";

/// personName: the person's name inside a contact as saved in WhatsApp, as SQL; NULL when no person is named.
/// `contact` and `party` are SQL text columns.
pub fn person_name(contact: &str, party: &str) -> String {
    // `[...new Set(NOT_NAMES)].join(",")`: each word once, where it first stands
    let mut words: Vec<&str> = Vec::new();
    NOT_NAMES.split_whitespace().for_each(|w| if !words.contains(&w) { words.push(w) });
    r#"(SELECT s.name FROM (
    SELECT part.n, initcap(string_agg(w.word, ' ' ORDER BY w.i)) AS name, max(length(w.key)) AS longest, part.txt ~ '^[A-Z]+$' AS code
    FROM regexp_split_to_table(regexp_replace(regexp_replace(${contact}, '\([^)]*\)?|\[[^\]]*\]?|\m[A-Za-z]{1,3}[0-9]+\M', ' ', 'g'), '^\s*(int-[^-]*-|t\s)', '', 'i'), '\s+-+\s*|-\s+') WITH ORDINALITY part(txt, n),
      LATERAL (SELECT word, i, regexp_replace(lower(word), '[^a-z]', '', 'g') AS key
        FROM regexp_split_to_table(split_part(part.txt, '-', 1), '[^A-Za-z.'']+') WITH ORDINALITY x(word, i)) w,
      LATERAL (SELECT regexp_replace(lower(${party}), '[^a-z]', '', 'g') AS joined, regexp_split_to_array(lower(${party}), '[^a-z]+') AS words) p
    WHERE w.key <> '' AND w.key <> ALL ('{${[...new Set(NOT_NAMES)].join(",")}}') AND w.key <> ALL (p.words)
      AND NOT (length(w.key) >= 4 AND position(w.key IN p.joined) > 0) AND NOT (length(w.key) >= 2 AND p.joined LIKE w.key || '%')
      AND NOT EXISTS (SELECT 1 FROM unnest(p.words) pw WHERE length(pw) >= 5 AND w.key LIKE pw || '%')
    GROUP BY part.n, part.txt) s
  WHERE s.longest >= 3 AND NOT (s.n > 2 AND s.code)
  ORDER BY s.n LIMIT 1)"#
        .replace("${contact}", contact)
        .replace("${party}", party)
        .replace(r#"${[...new Set(NOT_NAMES)].join(",")}"#, &words.join(","))
}

/// refreshPartyContacts' first statement: every way a party is written, with its key.
pub fn names_sql() -> String {
    r#"INSERT INTO party_name (party_name, party_key)
    SELECT party_name, ${UTIL_KEY("party_name")} FROM (SELECT DISTINCT party_name FROM enquiry WHERE party_name IS NOT NULL AND deleted_at IS NULL) x
    ON CONFLICT (party_name) DO UPDATE SET party_key = EXCLUDED.party_key WHERE party_name.party_key <> EXCLUDED.party_key"#
        .replace(r#"${UTIL_KEY("party_name")}"#, &util_key("party_name"))
}

/// refreshPartyContacts' second statement. Our own addresses, a contact marked Verify and one that names no person are
/// left out; a number both typed and in the WhatsApp master is one row; a row switched off (is_active false) is never touched.
pub fn contacts_sql() -> String {
    r#"WITH said AS MATERIALIZED (
      SELECT p.party_key AS key, e.enquiry_date AS day, coalesce(nullif(btrim(t."contactNo"), ''), e.enquiry_contact_no) AS nos, coalesce(nullif(btrim(t."emailId"), ''), e.enquiry_from_email) AS mails
        FROM enquiry e JOIN party_name p ON p.party_name = e.party_name LEFT JOIN "SmartsheetTender" t ON t."docketNumber" = btrim(e.docket_no) WHERE e.deleted_at IS NULL AND p.party_key <> ''),
    fresh AS (
      SELECT key, 'PHONE' AS kind, right(regexp_replace(x, '\D', '', 'g'), 10) AS norm, max(btrim(x)) AS value, NULL::text AS label, 'enquiry' AS source, max(day) AS last_seen
        FROM said, regexp_split_to_table(nos, '${PHONE_SPLIT}') x WHERE length(regexp_replace(x, '\D', '', 'g')) >= 6 GROUP BY 1, 3
      UNION ALL
      SELECT key, 'EMAIL', lower(btrim(m)), lower(btrim(m)), NULL, 'enquiry', max(day)
        FROM said, regexp_split_to_table(mails, '[,;\s]+') m WHERE m ~ '^[^@]+@[^@]+\.[^@]+$' AND m !~* '@laserpowerinfra\.com$' GROUP BY 1, 3
      UNION ALL
      SELECT key, 'PHONE', right(whatsapp_no, 10), '+' || whatsapp_no, name, 'whatsapp', NULL
        FROM (SELECT ${UTIL_KEY("party_company")} AS key, ${personName("contact_name", "party_company")} AS name, whatsapp_no FROM master_contact WHERE match_status IS DISTINCT FROM 'Verify' OFFSET 0) m
        WHERE key <> '' AND name IS NOT NULL),
    best AS MATERIALIZED (SELECT DISTINCT ON (key, kind, norm) f.key, f.kind, f.norm, f.value, f.label, f.source, (SELECT max(g.last_seen) FROM fresh g WHERE (g.key, g.kind, g.norm) = (f.key, f.kind, f.norm)) AS last_seen
      FROM fresh f ORDER BY key, kind, norm, (source = 'whatsapp') DESC, value),
    gone AS (DELETE FROM party_contact p WHERE p.is_active AND NOT EXISTS (SELECT 1 FROM best b WHERE (b.key, b.kind, b.norm) = (p.party_key, p.kind, p.norm)))
    INSERT INTO party_contact (party_key, kind, norm, value, label, source, last_seen)
    SELECT key, kind, norm, value, label, source, last_seen FROM best
    ON CONFLICT (party_key, kind, norm) DO UPDATE SET value = EXCLUDED.value, label = EXCLUDED.label, source = EXCLUDED.source, last_seen = EXCLUDED.last_seen
      WHERE party_contact.is_active AND (party_contact.value, party_contact.label, party_contact.source, party_contact.last_seen) IS DISTINCT FROM (EXCLUDED.value, EXCLUDED.label, EXCLUDED.source, EXCLUDED.last_seen)"#
        .replace("${PHONE_SPLIT}", PHONE_SPLIT)
        .replace(r#"${UTIL_KEY("party_company")}"#, &util_key("party_company"))
        .replace(r#"${personName("contact_name", "party_company")}"#, &person_name("contact_name", "party_company"))
}

const COUNTS: &str = "SELECT (SELECT count(*)::int FROM party_name) AS parties, (SELECT count(*)::int FROM party_contact) AS contacts";

/// refreshPartyContacts: both statements through `Db::exec` (so a dry run reports them and writes nothing), then the
/// counts it gives back: (parties, contacts). Safe to repeat.
pub async fn refresh(db: &Db) -> Result<(i64, i64)> {
    db.exec(&names_sql(), &[]).await?;
    db.exec(&contacts_sql(), &[]).await?;
    let n = db.rows(COUNTS, &[]).await?;
    Ok((n[0]["parties"].as_i64().unwrap_or(0), n[0]["contacts"].as_i64().unwrap_or(0)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What armouring 1bc8bba's refreshPartyContacts sends, word for word: taken by running it in Node with a database
    /// that only keeps the text of each query.
    const OLD: [&str; 3] = [
        r##"INSERT INTO party_name (party_name, party_key)
    SELECT party_name, btrim(regexp_replace(regexp_replace(regexp_replace(lower(coalesce(party_name, '')), '\([^)]*\)', ' ', 'g'), '[^a-z0-9 ]', ' ', 'g'), '\m(ltd|limited|pvt|private|co|company|the)\M|\s+', ' ', 'g')) FROM (SELECT DISTINCT party_name FROM enquiry WHERE party_name IS NOT NULL AND deleted_at IS NULL) x
    ON CONFLICT (party_name) DO UPDATE SET party_key = EXCLUDED.party_key WHERE party_name.party_key <> EXCLUDED.party_key"##,
        r##"WITH said AS MATERIALIZED (
      SELECT p.party_key AS key, e.enquiry_date AS day, coalesce(nullif(btrim(t."contactNo"), ''), e.enquiry_contact_no) AS nos, coalesce(nullif(btrim(t."emailId"), ''), e.enquiry_from_email) AS mails
        FROM enquiry e JOIN party_name p ON p.party_name = e.party_name LEFT JOIN "SmartsheetTender" t ON t."docketNumber" = btrim(e.docket_no) WHERE e.deleted_at IS NULL AND p.party_key <> ''),
    fresh AS (
      SELECT key, 'PHONE' AS kind, right(regexp_replace(x, '\D', '', 'g'), 10) AS norm, max(btrim(x)) AS value, NULL::text AS label, 'enquiry' AS source, max(day) AS last_seen
        FROM said, regexp_split_to_table(nos, '[,;/\n]+|\s{3,}') x WHERE length(regexp_replace(x, '\D', '', 'g')) >= 6 GROUP BY 1, 3
      UNION ALL
      SELECT key, 'EMAIL', lower(btrim(m)), lower(btrim(m)), NULL, 'enquiry', max(day)
        FROM said, regexp_split_to_table(mails, '[,;\s]+') m WHERE m ~ '^[^@]+@[^@]+\.[^@]+$' AND m !~* '@laserpowerinfra\.com$' GROUP BY 1, 3
      UNION ALL
      SELECT key, 'PHONE', right(whatsapp_no, 10), '+' || whatsapp_no, name, 'whatsapp', NULL
        FROM (SELECT btrim(regexp_replace(regexp_replace(regexp_replace(lower(coalesce(party_company, '')), '\([^)]*\)', ' ', 'g'), '[^a-z0-9 ]', ' ', 'g'), '\m(ltd|limited|pvt|private|co|company|the)\M|\s+', ' ', 'g')) AS key, (SELECT s.name FROM (
    SELECT part.n, initcap(string_agg(w.word, ' ' ORDER BY w.i)) AS name, max(length(w.key)) AS longest, part.txt ~ '^[A-Z]+$' AS code
    FROM regexp_split_to_table(regexp_replace(regexp_replace(contact_name, '\([^)]*\)?|\[[^\]]*\]?|\m[A-Za-z]{1,3}[0-9]+\M', ' ', 'g'), '^\s*(int-[^-]*-|t\s)', '', 'i'), '\s+-+\s*|-\s+') WITH ORDINALITY part(txt, n),
      LATERAL (SELECT word, i, regexp_replace(lower(word), '[^a-z]', '', 'g') AS key
        FROM regexp_split_to_table(split_part(part.txt, '-', 1), '[^A-Za-z.'']+') WITH ORDINALITY x(word, i)) w,
      LATERAL (SELECT regexp_replace(lower(party_company), '[^a-z]', '', 'g') AS joined, regexp_split_to_array(lower(party_company), '[^a-z]+') AS words) p
    WHERE w.key <> '' AND w.key <> ALL ('{dom,doms,deptt,dept,int,gmd,gem,abn,mr,mrs,ms,da,epc,ltd,pvt,limited,private,llp,opc,india,and,of,the,for,company,corporation,group,agency,agencies,agent,lnt,lt,larsen,toubro,tbea,dvvnl,nbpdcl,wbsedcl,kseb,ksebl,pgcil,msedcl,getco,mpjnm,jseb,tpsodl,rvnl,pdcl,sbpdcl,kpil,meil,bhel,ircon,nhai,rdso,jv,sail,polycab,lumino,purchase,purchases,purchasedepartment,managerpurchase,procurement,procure,manager,mgr,asst,assistant,associate,senior,sr,jr,dy,deputy,head,hod,director,dir,chief,cpo,cfo,ceo,coo,md,gm,agm,dgm,cgm,avp,vp,svp,president,ed,osd,cmd,ae,je,sdo,sse,ce,owner,executive,officer,engineer,engg,eng,engineering,coordinator,coordination,incharge,person,key,dealer,consignee,contractor,contract,contracts,sales,marketing,proprietor,department,division,div,site,store,stores,project,projects,proj,tender,tenders,tendering,supply,chain,management,scm,mmd,mm,finance,fin,accounts,technical,mechanical,mech,electromechanical,electro,electrical,electricals,elec,ele,materials,material,civil,water,rural,urban,irrigation,valve,valves,railway,railways,rly,power,distribution,commercial,office,cluster,hq,ho,desk,cable,cables,signalling,new,old,execution,planning,quality,inspection,factory,evaluation,approval,vendor,list,location,flexible,complaint,delivery,order,finalisation,section,sbu,iwsbu,wssbu,wwbu,bg,bd,ac,acs,cond,system,solution,solutions,security,industrial,infra,infrastructure,infrastructures,infratech,infraspace,construction,constructions,constr,const,enterprise,enterprises,service,services,technologies,developers,oil,gas,export,spec,gl,tl,di,dms,cs,noida,delhi,gurgaon,gurgao,mumbai,pune,nagpur,nasik,nashik,kolkata,kolkotta,durgapur,hyderabad,hyd,chennai,bangalore,banglore,bengaluru,telangana,ranchi,doranda,patna,bihar,jharkhand,jaipur,ajmer,kota,ahmedabad,vadodara,lucknow,kanpur,jhansi,prayagraj,mainpuri,jabalpur,bilaspur,raipur,punjab,haryana,rajasthan,gujarat,orissa,odisha,cuttack,bhubaneswar,bhubaneshwar,balasore,puri,koraput,malkangiri,athamalik,dholpur,guwahati,jorhat,shillong,itanagar,arunachal,manipur,mizoram,rangia,assam,mp,up,ap,ner,tirupati,tirupti,worli,dubai,uae,africa,south,north,east,west,kenya,nepal,bhutan,afghan,saarc,faridabad,vadod,khammam,acpl,kcpl,hld,dsp,rmd,vtl,bpcl,umpesl,tpcodl,tpnodl,ddl,mmj,rdss,jmc,oadr,exim,ent,mes,hr,motor,proc,samudhra,sector,township,electronics,hitech,bijlee,general,issue,srexecutive,srmanager,asstmanager,srgm,cc,dm,is,exp,limi,viral,videos}') AND w.key <> ALL (p.words)
      AND NOT (length(w.key) >= 4 AND position(w.key IN p.joined) > 0) AND NOT (length(w.key) >= 2 AND p.joined LIKE w.key || '%')
      AND NOT EXISTS (SELECT 1 FROM unnest(p.words) pw WHERE length(pw) >= 5 AND w.key LIKE pw || '%')
    GROUP BY part.n, part.txt) s
  WHERE s.longest >= 3 AND NOT (s.n > 2 AND s.code)
  ORDER BY s.n LIMIT 1) AS name, whatsapp_no FROM master_contact WHERE match_status IS DISTINCT FROM 'Verify' OFFSET 0) m
        WHERE key <> '' AND name IS NOT NULL),
    best AS MATERIALIZED (SELECT DISTINCT ON (key, kind, norm) f.key, f.kind, f.norm, f.value, f.label, f.source, (SELECT max(g.last_seen) FROM fresh g WHERE (g.key, g.kind, g.norm) = (f.key, f.kind, f.norm)) AS last_seen
      FROM fresh f ORDER BY key, kind, norm, (source = 'whatsapp') DESC, value),
    gone AS (DELETE FROM party_contact p WHERE p.is_active AND NOT EXISTS (SELECT 1 FROM best b WHERE (b.key, b.kind, b.norm) = (p.party_key, p.kind, p.norm)))
    INSERT INTO party_contact (party_key, kind, norm, value, label, source, last_seen)
    SELECT key, kind, norm, value, label, source, last_seen FROM best
    ON CONFLICT (party_key, kind, norm) DO UPDATE SET value = EXCLUDED.value, label = EXCLUDED.label, source = EXCLUDED.source, last_seen = EXCLUDED.last_seen
      WHERE party_contact.is_active AND (party_contact.value, party_contact.label, party_contact.source, party_contact.last_seen) IS DISTINCT FROM (EXCLUDED.value, EXCLUDED.label, EXCLUDED.source, EXCLUDED.last_seen)"##,
        r##"SELECT (SELECT count(*)::int FROM party_name) AS parties, (SELECT count(*)::int FROM party_contact) AS contacts"##,
    ];

    #[test]
    fn the_sql_is_the_old_sql() {
        assert_eq!(names_sql(), OLD[0]);
        assert_eq!(contacts_sql(), OLD[1]);
        assert_eq!(COUNTS, OLD[2]);
    }
}
