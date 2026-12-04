const path = require('node:path');
const {migratePatientIntakes}=require('./patient-intakes');
const PDFDocument = require('pdfkit');
const {caseAgeSql,visitAgeSql,ageGroupSql}=require('./age-groups');

const facilitySeal = path.join(__dirname, '../../assets/img/murcia-main-primary-care.png');

// Summaries contain no resident names or identifiers. A return visit is counted
// in the visit section, not again as a newly recorded disease case.
async function dailyReportData(db, user, period) {
    const scoped = user.role === 'bhw';
    if (scoped && !user.barangay_id) throw Object.assign(new Error('An assigned barangay is required.'), {status:403});
    const scope = scoped ? ' AND h.barangay_id=?' : '';
    const params = [period.start, period.end, ...(scoped ? [user.barangay_id] : [])];
    const condition = `CASE WHEN h.disease_review_status IN ('Pending','Clarification')
        THEN CONCAT(COALESCE(NULLIF(h.disease_reported,''),'Unlisted condition'),' (',h.disease_review_status,')')
        ELSE COALESCE(h.disease,'Not recorded') END`;
    const [cases] = await db.execute(`SELECT b.name AS barangay, ${condition} AS condition_label,
        h.status, ${ageGroupSql(caseAgeSql('h'))} AS age_group, COUNT(*) AS count FROM health_cases h JOIN barangays b ON b.id=h.barangay_id
        WHERE h.date_recorded>=? AND h.date_recorded<?${scope}
        GROUP BY b.id,b.name,condition_label,h.status,age_group ORDER BY b.name,condition_label,h.status,age_group`, params);
    const [visits] = await db.execute(`SELECT b.name AS barangay, ${condition} AS condition_label,
        v.nature_of_visit, v.transaction_mode, ${ageGroupSql(visitAgeSql())} AS age_group, COUNT(*) AS count
        FROM case_visits v JOIN health_cases h ON h.id=v.case_id JOIN barangays b ON b.id=h.barangay_id
        WHERE v.consultation_date>=? AND v.consultation_date<?${scope}
        GROUP BY b.id,b.name,condition_label,v.nature_of_visit,v.transaction_mode,age_group
        ORDER BY b.name,condition_label,v.nature_of_visit,v.transaction_mode,age_group`, params);
    let scopeLabel = 'All barangays';
    let barangayVisitCount;
    if (scoped) {
        const [rows] = await db.execute('SELECT name FROM barangays WHERE id=?', [user.barangay_id]);
        scopeLabel = rows[0]?.name || 'Assigned barangay';
        const countVisits=()=>db.execute('SELECT COUNT(*) AS count FROM patient_intakes WHERE visit_date>=? AND visit_date<? AND barangay_id=?',params);
        const [[total]]=await countVisits().catch(async error=>{
            if(error.code!=='ER_NO_SUCH_TABLE')throw error;
            await migratePatientIntakes(db);
            return countVisits();
        });
        barangayVisitCount=Number(total.count);
    }
    const total = rows => rows.reduce((sum, row) => sum + Number(row.count), 0);
    return {cases, visits, scopeLabel, caseCount:total(cases), visitCount:total(visits),
        ...(scoped ? {barangayVisitCount} : {})};
}

function renderReportHeading(doc, title, subtitle) {
    const left=doc.page.margins.left, width=doc.page.width-left-doc.page.margins.right;
    const ink="#163546", muted="#425c6a", teal="#126259";
    doc.image(facilitySeal,left,49,{fit:[50,50]});
    doc.font('Helvetica-Bold').fontSize(9).fillColor(teal)
        .text('MURCIA MAIN  /  PRIMARY CARE FACILITY',left+63,49,{width:width-63});
    doc.fontSize(20).fillColor(ink)
        .text(title,left+63,64,{width:width-63});
    doc.font('Helvetica').fontSize(10).fillColor(muted)
        .text(subtitle,left+63,91,{width:width-63});
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#9a3412')
        .text('ACADEMIC SAMPLE - NOT FOR OFFICIAL SUBMISSION',left,114,{width});
    doc.moveTo(left,131).lineTo(left+width,131).lineWidth(1).strokeColor('#cadbd9').stroke();
    doc.y=140;
}

// Submitted snapshots may contain multiple rows for the same displayed case group.
function displayedCaseGroups(rows) {
    const groups = new Map();
    for (const {barangay, condition_label, status, age_group, count} of rows) {
        const key = JSON.stringify([barangay, condition_label, status, age_group]);
        if (!groups.has(key)) groups.set(key, {barangay, condition_label, status, age_group, count:0});
        groups.get(key).count += Number(count);
    }
    return [...groups.values()];
}

function renderDailyReport(doc, data, period, role, options={}) {
    const barangayReport = role === 'bhw';
    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    const bottom = () => doc.page.height - doc.page.margins.bottom;
    const date=new Date(period.start+'T00:00:00Z').toLocaleDateString('en-PH',{year:'numeric',month:'long',day:'numeric',timeZone:'UTC'});
    const ink='#163546', muted='#425c6a', teal='#126259';
    const pageHeading = (continued=false) => renderReportHeading(doc,
        `${role.toUpperCase()} ${options.daily?'Daily':'Today'} Report${continued?' (continued)':''}`,
        `${date}  |  ${data.scopeLabel}  |  Philippine time`);
    pageHeading();
    const totals = [
        ['Recorded disease cases', data.caseCount, 'By recorded case date'],
        ['Clinical assessments', data.visitCount, 'By assessment visit date']
    ];
    if (barangayReport) totals.unshift(['BHW visits', data.barangayVisitCount ?? 'Unavailable', 'By BHW visit date']);
    const cardWidth = (width - 12 * (totals.length - 1)) / totals.length;
    for (const [index, [label, total, caption]] of totals.entries()) {
        const x = left + index * (cardWidth + 12);
        doc.roundedRect(x, 145, cardWidth, 71, 7).fillAndStroke('#eef6f4', '#dbeae6');
        doc.font('Helvetica-Bold').fontSize(10).fillColor(teal).text(label, x + 13, 156, {width:cardWidth - 26});
        doc.fontSize(typeof total === 'number' ? 23 : 14).fillColor(ink).text(String(total), x + 13, 171, {width:cardWidth - 26});
        doc.font('Helvetica').fontSize(8.5).fillColor(muted).text(caption, x + 13, 199, {width:cardWidth - 26});
    }
    doc.y = 230;
    function table(title, columns, rows, empty) {
        const heading=()=>{
            doc.font('Helvetica-Bold').fontSize(12).fillColor('#0f172a').text(title,left,doc.y+8,{width});
            doc.fontSize(9);
            const y=doc.y+10, height=Math.max(...columns.map(c=>doc.heightOfString(c.label,{width:c.width-12})))+16;
            doc.roundedRect(left,y,width,height,4).fill('#e1eeec');
            let x=left;
            for(const c of columns){
                doc.fillColor(ink).text(c.label,x+6,y+8,{width:c.width-12,align:c.align});
                x+=c.width;
            }
            doc.y=y+height;
        };
        const newPage=()=>{doc.addPage();pageHeading(true);heading();};
        if(doc.y+100>bottom()) {doc.addPage();pageHeading(true);}
        heading();
        if(!rows.length){doc.font('Helvetica').fontSize(10).fillColor('#64748b').text(empty,left+6,doc.y+12,{width:width-12});doc.moveDown();return;}
        rows.forEach((row,index)=>{
            doc.font('Helvetica').fontSize(9);
            const height=Math.max(...columns.map(c=>doc.heightOfString(String(row[c.key]??'Not recorded'),{width:c.width-12})))+18;
            if(doc.y+height>bottom())newPage();
            doc.font('Helvetica').fontSize(9);
            const y=doc.y;doc.rect(left,y,width,height).fill(index%2?'#f8fafc':'#ffffff');
            let x=left;
            for(const c of columns){
                doc.fillColor('#334155').text(String(row[c.key]??'Not recorded'),x+6,y+9,{width:c.width-12,align:c.align});
                x+=c.width;
            }
            doc.y=y+height;
        });
        doc.y+=12;
    }
    table('1. Recorded disease cases', [
        {label:'Barangay',key:'barangay',width:85},{label:'Recorded condition',key:'condition_label',width:210},
        {label:'Case status',key:'status',width:82},{label:'Age group',key:'age_group',width:78},{label:'Cases',key:'count',width:width-455,align:'right'}
    ], displayedCaseGroups(data.cases), 'No disease cases were recorded for this date and scope.');
    table('2. Clinical assessments', [
        {label:'Barangay',key:'barangay',width:80},{label:'Recorded condition',key:'condition_label',width:137},
        {label:'Visit type',key:'nature_of_visit',width:104},{label:'Arrival method',key:'transaction_mode',width:82},
        {label:'Age group',key:'age_group',width:61},{label:'Visits',key:'count',width:width-464,align:'right'}
    ], data.visits, 'No clinical assessments were recorded for this date and scope.');

    const notes = [
        'Disease cases use the recorded case date. The count includes archived cases.',
        'Clinical assessments use the visit date. Follow-ups and admissions linked to an existing case add an assessment to the visit count. The original case stays on its recorded date.',
        'Age is measured on the case or visit date. Age groups are 0-5, 6-12, 13-17, 18-59 and 60+ years. Missing ages appear as Not recorded.',
        'Generate a fresh report after entering late records or saving corrections. It uses the latest available case status and classification.'
    ];
    if (barangayReport) notes.unshift('BHW visits are counted separately by visit date. A referral request is BHW activity. Any resulting disease case or assessment uses its own saved clinical record.');
    const noteWidth = width - 24;
    doc.font('Helvetica').fontSize(9);
    const noteHeight = 38 + notes.reduce((height,text) => height + doc.heightOfString(text,{width:noteWidth}) + 5, 0);
    if (doc.y + noteHeight + 10 > bottom()) { doc.addPage(); pageHeading(true); }
    const noteY = doc.y + 10;
    doc.roundedRect(left,noteY,width,noteHeight,6).fill('#f3f7fa');
    doc.font('Helvetica-Bold').fontSize(10).fillColor(ink).text('How counts are calculated',left+12,noteY+10,{width:noteWidth});
    doc.font('Helvetica').fontSize(9).fillColor(muted);
    for (const note of notes) doc.text(note,left+12,doc.y+5,{width:noteWidth});
}

function dailyReportPdf(data, period, role, options={}) {
    return new Promise((resolve,reject)=>{
        const doc=new PDFDocument({size:'A4',margin:42}),chunks=[];
        doc.on('data',chunk=>chunks.push(chunk));doc.on('error',reject);doc.on('end',()=>resolve(Buffer.concat(chunks)));
        try {renderDailyReport(doc,data,period,role,options);doc.end();} catch(error) {doc.destroy();reject(error);}
    });
}
module.exports={dailyReportData,renderDailyReport,dailyReportPdf,renderReportHeading,displayedCaseGroups};
