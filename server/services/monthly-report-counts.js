'use strict';
const { month, next } = require('./monthly-data');
const { reportingExcluded } = require('./case-reporting');

async function monthRows(db, value, barangayId) {
    month(value);
    const scope = barangayId === undefined ? '' : ' AND h.barangay_id=?';
    const params = [value + '-01', next(value) + '-01'];
    if (barangayId !== undefined) params.push(barangayId);
    const [rows] = await db.execute(
        `SELECT h.id,DATE_FORMAT(h.date_recorded,'%Y-%m-%d') AS date_recorded,COALESCE(d.name,h.disease) AS disease,h.disease_review_status,b.name AS barangay FROM health_cases h JOIN barangays b ON b.id=h.barangay_id LEFT JOIN disease_registry d ON d.id=h.disease_id WHERE h.date_recorded>=? AND h.date_recorded<? AND NOT ${reportingExcluded('h.id')}${scope} ORDER BY h.id`,
        params
    );
    return rows;
}

module.exports = { monthRows };
