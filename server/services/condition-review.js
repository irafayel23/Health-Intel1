const { plain, invalid } = require('./service-errors');
const { transaction } = require('./database-transaction');
const { caseAuditDetails } = require('./case-audit');
const { PENDING_DISEASE, reviewVersion } = require('./disease-review');

const bands = require('./catalog-bands');

function createConditionReview(db) {
    return {
        async clarify(id, user, reported, source) {
            await transaction(db, async (connection) => {
                const [[row]] = await connection.execute(
                    'SELECT * FROM health_cases WHERE id=? AND barangay_id=? FOR UPDATE',
                    [id, user.barangay_id]
                );
                if (!row) throw invalid('Case not found.', 404);
                if (row.is_archived || row.disease_review_status !== 'Clarification')
                    throw invalid('Refresh the record. This case is not awaiting clarification.', 409);
                await connection.execute(
                    "UPDATE health_cases SET disease_reported=?,condition_source=?,disease_review_status='Pending' WHERE id=?",
                    [reported, source, row.id]
                );
                await connection.execute(
                    "INSERT INTO system_audit_logs(user_id,role,action,details) VALUES(?,'BHW','Condition Clarification Supplied',?)",
                    [
                        user.system_id,
                        caseAuditDetails(row.id, `Clarification supplied for case #REC-${row.id}.`, {
                            before: { reported: row.disease_reported, source: row.condition_source },
                            after: { reported, source }
                        })
                    ]
                );
            });
        },

        async queue() {
            const [data] = await db.execute(`SELECT h.id,h.patient_name,h.barangay_id,b.name AS barangay_name,
                            DATE_FORMAT(h.date_recorded,'%Y-%m-%d') AS date_recorded,h.severity,h.status,h.is_archived,
                            h.disease_reported,h.condition_source,h.disease_review_status,h.disease_review_note,h.encoded_by
                            FROM health_cases h LEFT JOIN barangays b ON b.id=h.barangay_id
                            WHERE h.disease_review_status IN ('Pending','Clarification') ORDER BY h.created_at,h.id`);
            return data;
        },

        async resolve(id, input, note, user) {
            const rule = input.action === 'new' ? bands.validate(input.bands) : null;
            if (rule) await bands.prepare(db,rule);
            const result = await transaction(
                db,
                async (connection) => {
                    // All registry additions serialize on the same lock used by Admin.
                    const [[initial]] = await connection.execute(
                        'SELECT barangay_id FROM health_cases WHERE id=?',
                        [id]
                    );
                    if (!initial) throw invalid('Case not found.', 404);
                    await connection.execute('SELECT id FROM barangays WHERE id=? FOR UPDATE', [
                        initial.barangay_id
                    ]);
                    const [[row]] = await connection.execute(
                        'SELECT * FROM health_cases WHERE id=? FOR UPDATE',
                        [id]
                    );
                    if (!['Pending', 'Clarification'].includes(row.disease_review_status))
                        throw invalid('This case has already been reviewed. Refresh the list.', 409);
                    if (input.version !== reviewVersion(row))
                        throw invalid('This case changed. Refresh the list and reopen its review.', 409);
                    if (row.is_archived)
                        throw invalid('Restore the archived case before resolving its classification.', 409);
                    if (input.action === 'clarification') {
                        await connection.execute(
                            "UPDATE health_cases SET disease_review_status='Clarification',disease_review_note=?,disease_reviewed_by=?,disease_reviewed_at=NOW() WHERE id=?",
                            [note, user.system_id, id]
                        );
                        await connection.execute(
                            "INSERT INTO system_audit_logs(user_id,role,action,details) VALUES(?,'MHO','Disease Clarification Requested',?)",
                            [
                                user.system_id,
                                caseAuditDetails(id, `Case #REC-${id} needs clarification.`, { note })
                            ]
                        );
                        return { review_status: 'Clarification' };
                    }
                    let registry;
                    if (input.action === 'new') {
                        const name = plain(input.name, 'new condition name', 255);
                        if (name.toLowerCase() === PENDING_DISEASE.toLowerCase())
                            throw invalid('Choose the actual condition name.');
                        const [duplicates] = await connection.execute(
                            'SELECT id,status,is_archived FROM disease_registry WHERE LOWER(TRIM(name))=LOWER(?)',
                            [name]
                        );
                        if (duplicates.length)
                            throw invalid(
                                'This name exists in the active or archived registry. Select it or ask Admin to restore it.',
                                409
                            );
                        // Category/classification are legacy metadata, not patient severity or an official mapping.
                        const [created] = await connection.execute(
                            connection.normalizedSchema
                                ? "INSERT INTO disease_registry(name,category,classification,status) VALUES(?,'morbidity','Standard','Active')"
                                : "INSERT INTO disease_registry(name,category,classification,status,is_archived) VALUES(?,'morbidity','Standard','Active',0)",
                            [name]
                        );
                        await bands.save(connection, created.insertId, rule, user.system_id, 'MHO');
                        registry = { id: created.insertId, name };
                        await connection.execute(
                            "INSERT INTO system_audit_logs(user_id,role,action,details) VALUES(?,'MHO','Registry Updated',?)",
                            [
                                user.system_id,
                                caseAuditDetails(
                                    id,
                                    `Approved a new condition category for case #REC-${id}.`,
                                    { disease_id: registry.id }
                                )
                            ]
                        );
                    } else {
                        const registryId = Number(input.disease_id);
                        if (!Number.isSafeInteger(registryId) || registryId < 1)
                            throw invalid('Select an existing condition.');
                        const [[selected]] = await connection.execute(
                            "SELECT id,name FROM disease_registry WHERE id=? AND status='Active' AND is_archived=0 FOR UPDATE",
                            [registryId]
                        );
                        if (!selected)
                            throw invalid('The selected condition is unavailable. Refresh the registry.');
                        registry = selected;
                    }
                    const [duplicates] = await connection.execute(
                        `SELECT id FROM health_cases WHERE id<>? AND barangay_id=? AND disease=? AND date_recorded=? AND
                                (resident_id=? OR (first_name=? AND last_name=? AND birthdate=? AND suffix=?)) LIMIT 1`,
                        [
                            id,
                            row.barangay_id,
                            registry.name,
                            row.date_recorded,
                            row.resident_id,
                            row.first_name,
                            row.last_name,
                            row.birthdate,
                            row.suffix
                        ]
                    );
                    if (duplicates.length)
                        throw invalid(
                            'Another case matches this resident, condition and date. Review the duplicate before classifying.',
                            409
                        );
                    await connection.execute(
                        "UPDATE health_cases SET disease=?,disease_id=?,disease_review_status='Reviewed',disease_review_note=?,disease_reviewed_by=?,disease_reviewed_at=NOW() WHERE id=?",
                        [registry.name, registry.id, note, user.system_id, id]
                    );
                    await connection.execute(
                        "INSERT INTO system_audit_logs(user_id,role,action,details) VALUES(?,'MHO','Disease Classification Reviewed',?)",
                        [
                            user.system_id,
                            caseAuditDetails(id, `Classification reviewed for case #REC-${id}.`, {
                                before: { disease: row.disease, review_status: row.disease_review_status },
                                after: { disease: registry.name, disease_id: registry.id },
                                note
                            })
                        ]
                    );
                    return { review_status: 'Reviewed', disease: registry.name };
                },
                'disease-registry'
            );
            return result;
        }
    };
}

module.exports = { createConditionReview };
