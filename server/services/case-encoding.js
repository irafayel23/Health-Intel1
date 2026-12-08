const { encodingClassification } = require('./disease-review');
const { ageOnDate, todayInManila } = require('./patient-validation');
const { transaction } = require('./database-transaction');
const { invalid } = require('./service-errors');
const { caseAuditDetails } = require('./case-audit');
const { validateVisit, saveVisit, saveExistingVisit } = require('./case-visits');
const {selectedResident,reviewNewResident}=require('./encoding-residents');
const {guardResidentIdentity,guardResidentVisit}=require('./resident-vital');
const {lockReferralAssessment,linkReferralAssessment}=require('./patient-intakes');

function createCaseEncoding(db) {
    return {
        async save(patient, input, brgy_id, systemId, actorRole) {
            if (actorRole === 'MHO' && input.intake_id == null &&
                input.visit?.nature_of_visit === 'Follow-up visit' && input.visit?.transaction_mode === 'Referral') {
                throw invalid('Open the linked BHW referral in Referrals to record a referred follow-up.');
            }
            const unlinkedVisit = input.intake_id == null ? validateVisit(input.visit, patient.date_recorded) : null;
            return transaction(db, async (connection) => {
                const [selectedBarangays] = await connection.execute(
                    'SELECT id,name FROM barangays WHERE id=? FOR UPDATE',
                    [brgy_id]
                );
                if (!selectedBarangays.length) {
                    throw invalid('Select an existing barangay.');
                }
                const intake = await lockReferralAssessment(connection,input,brgy_id,actorRole,systemId);
                let visit = unlinkedVisit;
                if (intake) {
                    if (input.visit?.transaction_mode !== 'Referral') throw invalid('Use Referral as the transaction mode.');
                    const sourceCase = intake.source_case_id == null ? null : Number(intake.source_case_id);
                    if (sourceCase !== null && (input.visit.nature_of_visit !== 'Follow-up visit' || input.visit.case_id !== sourceCase)) {
                        throw invalid('Record this follow-up under the original disease case.',409);
                    }
                    visit = validateVisit({
                        ...input.visit,
                        referred_by: intake.recorded_by ? selectedBarangays[0].name + ' · ' + intake.recorded_by : selectedBarangays[0].name + ' BHW',
                        referral_reason: intake.referral_reason
                    },patient.date_recorded);
                }
                const intakeId = intake?.id;
                const chosen=await selectedResident(connection,input,patient,brgy_id);
                if(chosen)patient.selected_resident_id=chosen.id;
                if (visit && visit.nature_of_visit !== 'New consultation/case') {
                    const result = await saveExistingVisit(connection, patient, visit, brgy_id, systemId, actorRole);
                    await linkReferralAssessment(connection,intakeId,result.id,systemId);
                    return result;
                }
                const reviewedNewResident = await reviewNewResident(connection, input, patient, brgy_id, actorRole);
                if (chosen) await guardResidentVisit(connection, chosen.id, patient.date_recorded);
                else if (input.patient_mode !== 'new') await guardResidentIdentity(connection,patient,brgy_id);
                const classification = await encodingClassification(connection, input, patient);
                patient.disease = classification.disease;
                const [duplicates] = await connection.execute(
                    "SELECT id FROM health_cases WHERE barangay_id=? AND first_name=? AND last_name=? AND birthdate=? AND disease=? AND date_recorded=? AND (? IS NULL OR disease_reported=?) AND suffix=?" + (chosen ? " AND (resident_id=? OR resident_id IS NULL)" : reviewedNewResident ? " AND resident_id IS NULL" : "") + " LIMIT 1",
                    [
                        brgy_id,
                        patient.first_name,
                        patient.last_name,
                        patient.birthdate,
                        patient.disease,
                        patient.date_recorded,
                        classification.reported,
                        classification.reported,
                        patient.suffix,
                        ...(chosen ? [chosen.id] : [])
                    ]
                );
                if (duplicates.length) {
                    const error = invalid(
                        'A matching case already exists for this person, disease and date. Review the existing record before encoding again.',
                        409
                    );
                    error.code = 'POSSIBLE_DUPLICATE';
                    throw error;
                }
                const [residents] = chosen ? [[{id:chosen.id}]] : input.patient_mode === 'new' ? [[]] : await connection.execute(
                    "SELECT id FROM residents WHERE first_name=? AND last_name=? AND birthdate=? AND barangay_id=? AND TRIM(REGEXP_REPLACE(purok,'[[:space:]]+',' '))=? AND suffix=? LIMIT 2",
                    [patient.first_name, patient.last_name, patient.birthdate, brgy_id, patient.purok, patient.suffix]
                );
                if (residents.length > 1) {
                    throw invalid(
                        'Multiple matching resident profiles need review. Ask the Admin to check them before saving.',
                        409
                    );
                }
                let resident_id = residents[0]?.id;
                if (!resident_id) {
                    const [resident] = await connection.execute(
                        'INSERT INTO residents (first_name,last_name,patient_name,birthdate,age,purok,barangay_id,suffix) VALUES (?,?,?,?,?,?,?,?)',
                        [
                            patient.first_name,
                            patient.last_name,
                            patient.patient_name,
                            patient.birthdate,
                            ageOnDate(patient.birthdate, todayInManila()),
                            patient.purok,
                            brgy_id,
                            patient.suffix
                        ]
                    );
                    resident_id = resident.insertId;
                }
                const [result] = await connection.execute(
                    'INSERT INTO health_cases (resident_id,first_name,last_name,patient_name,birthdate,age,purok,disease,remarks,status,encoded_by,barangay_id,date_recorded,severity,disease_id,disease_review_status,disease_reported,condition_source,suffix) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                    [
                        resident_id,
                        patient.first_name,
                        patient.last_name,
                        patient.patient_name,
                        patient.birthdate,
                        patient.age,
                        patient.purok,
                        patient.disease,
                        patient.remarks,
                        patient.status,
                        systemId,
                        brgy_id,
                        patient.date_recorded,
                        patient.severity,
                        classification.disease_id,
                        classification.review,
                        classification.reported,
                        classification.source,
                        patient.suffix
                    ]
                );
                const visitId = visit ? await saveVisit(connection, result.insertId, patient, visit, systemId) : null;
                await linkReferralAssessment(connection,intakeId,result.insertId,systemId);
                await connection.execute(
                    'INSERT INTO system_audit_logs (user_id,role,action,details) VALUES (?,?,?,?)',
                    [
                        systemId,
                        actorRole,
                        actorRole === 'MHO' ? 'Walk-in Case Encoded' : 'Patient Encoded',
                        caseAuditDetails(
                            result.insertId,
                            `Created case #REC-${result.insertId} · ${selectedBarangays[0].name} · Case date: ${patient.date_recorded} · Saved.`,
                            { barangay_id: brgy_id, review_status: classification.review, resident_id, identity_reviewed: Boolean(reviewedNewResident) }
                        )
                    ]
                );
                return { id: result.insertId, visit_id: visitId, new_case: true, review_status: classification.review };
            }, input.patient_mode === 'new' ? 'new-resident-registration' : undefined);
        }
    };
}

module.exports = { createCaseEncoding };
