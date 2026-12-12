// Public-health planning actions adapted from WHO guidance.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.HealthIntelActionGuidance = factory();
})(typeof window === 'object' ? window : this, function () {
    'use strict';

    const sources = {
        "respiratory": {
            "label": "WHO · How can I avoid getting the flu?",
            "url": "https://www.who.int/news-room/questions-and-answers/item/how-can-i-avoid-getting-the-flu"
        },
        "influenza": {
            "label": "WHO · Seasonal influenza",
            "url": "https://www.who.int/news-room/fact-sheets/detail/influenza-(seasonal)"
        },
        "gastro": {
            "label": "WHO · Diarrhoeal disease",
            "url": "https://www.who.int/news-room/fact-sheets/detail/diarrhoeal-disease"
        },
        "pressure": {
            "label": "WHO · Hypertension",
            "url": "https://www.who.int/news-room/fact-sheets/detail/hypertension"
        },
        "vertigo": {
            "label": "WHO · Falls prevention",
            "url": "https://www.who.int/news-room/fact-sheets/detail/falls"
        },
        "skin": {
            "label": "WHO · Integrated approach to common skin conditions",
            "url": "https://www.who.int/publications/i/item/9789292800024"
        },
        "assessment": {
            "label": "WHO and ICRC · Basic Emergency Care",
            "url": "https://www.who.int/teams/integrated-health-services/clinical-services-and-systems/emergency-and-critical-care/bec"
        },
        "surveillance": {
            "label": "WHO · Stages of an outbreak investigation",
            "url": "https://www.who.int/emergencies/outbreak-toolkit/standardized-data-collection-tools/investigating-outbreak-of-unknown-disease"
        }
    };
    const actions = {
        "Cough": [
            "Prepare cough hygiene reminders",
            "Barangay health workers",
            [
                "Check that community health activities in {place} have soap and water for handwashing.",
                "Show residents how to cover coughs and sneezes and wash their hands afterward."
            ],
            "respiratory"
        ],
        "URTI": [
            "Review prevention in shared spaces",
            "Barangay health workers and health station staff",
            [
                "Check handwashing supplies and ventilation in shared waiting areas serving {place}.",
                "Remind residents to clean their hands after coughing, sneezing, or blowing their nose."
            ],
            "respiratory"
        ],
        "ARI": [
            "Review urgent respiratory referrals",
            "MHO nurse and barangay health workers",
            [
                "Confirm the receiving facility, contact number, and transport plan for urgent breathing problems in {place}.",
                "Review the existing triage and referral procedure with health station staff."
            ],
            "assessment"
        ],
        "Influenza": [
            "Coordinate seasonal influenza outreach",
            "MHO immunization team and barangay health workers",
            [
                "Confirm seasonal influenza vaccination availability for {place}.",
                "Share the schedule where available and use local eligibility criteria to guide outreach."
            ],
            "influenza"
        ],
        "Acute Gastroenteritis": [
            "Check rehydration supplies and water safety",
            "Health station nurse and municipal sanitation officer",
            [
                "Check oral rehydration solution stocks and expiry dates at the health station serving {place}.",
                "Share safe drinking water and handwashing reminders with residents."
            ],
            "gastro"
        ],
        "Hypertension": [
            "Prepare blood pressure screening and follow-up",
            "MHO nurse and barangay health workers",
            [
                "Check that the blood pressure monitor works and suitable cuff sizes are available for screening in {place}.",
                "Confirm how staff will arrange follow-up assessment for residents with elevated readings."
            ],
            "pressure"
        ],
        "Vertigo": [
            "Reduce fall hazards and support assessment",
            "Health station staff and MHO clinician",
            [
                "Check for trip hazards and provide seating at the health station serving {place}.",
                "Confirm where barangay staff can help residents with dizziness arrange a clinical assessment."
            ],
            "vertigo"
        ],
        "All types of skin disease": [
            "Coordinate skin assessment and referral",
            "MHO clinician and barangay health workers",
            [
                "Confirm where residents of {place} can access skin assessment.",
                "Review how staff document persistent or unclear symptoms and arrange referral when clinically advised."
            ],
            "skin"
        ],
        "Fever unknown origin": [
            "Review unexplained fever reports",
            "MHO surveillance focal person and clinician",
            [
                "Review confirmed reports from {place} for an unusual pattern by time and location.",
                "Confirm who receives referrals for clinical assessment and who reviews unusual reporting patterns."
            ],
            "surveillance"
        ],
        "Infection all types": [
            "Review infection reports by diagnosis",
            "MHO surveillance focal person",
            [
                "Review the diagnoses included in the infection count for {place}.",
                "If confirmed reports show an unusual rise, verify the records and review the affected locations and dates."
            ],
            "surveillance"
        ]
    };

    function prediction(view, predicted, previous, target = view.production?.['1']?.target) {
        if (!Number.isFinite(predicted) || predicted < 0) return [];
        const selection = actions[view.disease];
        if (!Array.isArray(selection)) return [];

        const [title, owner, checks, source] = selection;
        const place = view.barangay === 'ALL' ? 'the selected barangays' : view.barangay;
        const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(target || '')
            ? new Date(target + '-01T12:00:00Z').toLocaleDateString('en-PH', {
                month: 'long', year: 'numeric', timeZone: 'UTC'
            })
            : 'the selected month';
        const count = Math.round(predicted);
        const reason = view.disease + ': about ' + count + ' estimated cases for ' + month + '.';
        const steps = checks.map(check => check.replace('{place}', place));
        const result = [{ id: 'R2', title, owner, steps, action:steps.join(' '), reason, source: sources[source] }];
        if (count === previous || !Number.isFinite(previous) || predicted === 0) return result;

        if (count > previous) {
            result.push({
                id: 'R3', title: 'Check current reports before changing services', owner: 'MHO reporting team', reason,
                action: 'For ' + month + ' in ' + place + ', verify that reports are complete and check for a rise in confirmed cases before adjusting staffing, supplies or outreach.',
                source: sources.surveillance
            });
        } else {
            result.push({
                id: 'R4', title: 'Keep planned care and outreach in place', owner: 'MHO nurse and BHW team', reason,
                action: 'Keep planned care and advised return visits for ' + place + ' on the schedule for ' + month + '. Review changes against verified reports and current service demand.',
                source: sources[source]
            });
        }
        if (previous === 0 && count > 0) {
            result.push({
                id: 'R5', title: 'Check whether the zero count was confirmed', owner: 'MHO reporting team', reason,
                action: 'Ask the barangay reporting team whether a complete report confirmed zero cases. Resolve any missing report before interpreting the estimated change.',
                source: sources.surveillance
            });
        }
        return result;
    }

    // Local preparedness checklists. WHO references support the general topic,
    // not these local cutoffs or a particular stock quantity.
    const plans = {
        Cough: [
            'Check cough etiquette signs and routine tissue and soap stocks at intake.',
            'Prepare tissues, masks and hand hygiene supplies at intake. Check waste bins and name a staff member to refill supplies.',
            'Check reserve masks and tissues against current use. Ask the MHO to review extra respiratory intake space and staffing.'
        ],
        URTI: [
            'Check soap and water at handwashing stations and keep hand hygiene reminders visible.',
            'Restock soap and paper towels. Check ventilation and arrange a refill schedule for shared waiting areas.',
            'Review handwashing supply reserves and waiting area capacity. Identify an extra intake station if visits increase.'
        ],
        ARI: [
            'Verify respiratory referral contacts and the location of assessment equipment.',
            'Check pulse oximeters, batteries and referral forms. Confirm transport contacts with the receiving facility.',
            'Ask the MHO to verify backup respiratory assessment equipment, transport availability and staff coverage for urgent referrals.'
        ],
        Influenza: [
            'Keep influenza prevention materials and the local vaccination schedule up to date.',
            'Prepare masks, tissues and influenza information sheets. Check outreach schedules with the immunization team.',
            'Review respiratory waiting space and reserve masks. Coordinate additional influenza outreach or consultation slots with the MHO.'
        ],
        'Acute Gastroenteritis': [
            'Check expiry dates on oral rehydration supplies and review safe water reminders.',
            'Prepare oral rehydration salts, clean water and cups. Review stock gaps with the health station nurse.',
            'Review reserve oral rehydration stocks and assessment capacity. Coordinate a check of verified reports with sanitation staff.'
        ],
        Hypertension: [
            'Check the blood pressure monitor and routine follow-up register.',
            'Prepare suitable cuff sizes, spare batteries and blood pressure recording sheets. Review scheduled follow-ups.',
            'Verify backup monitors and cuff availability. Ask the MHO to review additional blood pressure check slots and refill appointment capacity.'
        ],
        Vertigo: [
            'Keep paths clear and check seating for residents reporting dizziness.',
            'Reserve accessible seating near assessment rooms and prepare fall prevention information and referral forms.',
            'Review assisted movement and seating capacity. Arrange additional staff support and review available assessment slots.'
        ],
        'All types of skin disease': [
            'Check private examination space and routine skin assessment forms.',
            'Prepare examination gloves, lighting and clean examination supplies. Check availability of private consultation slots.',
            'Review reserve examination supplies and additional private clinic capacity. Check the referral roster with the MHO.'
        ],
        'Fever unknown origin': [
            'Check thermometers and the contact list for unexplained fever referrals.',
            'Prepare thermometers, cleaning supplies and fever assessment forms. Confirm the receiving clinician’s schedule.',
            'Verify backup thermometers and referral coverage. Ask the MHO to review confirmed fever reports and assessment capacity.'
        ],
        'Infection all types': [
            'Check infection register entries for specific diagnoses and duplicate reports.',
            'Prepare case review forms and hand hygiene supplies. Group verified records by diagnosis before requesting specific materials.',
            'Arrange an MHO review of diagnosis groups and reporting completeness. Check infection prevention reserves against verified demand.'
        ]
    };
    function preparedness(disease, mean, rule) {
        if (!Number.isFinite(mean) || mean < 0) return null;
        if (!Number.isInteger(rule?.moderate) || !Number.isInteger(rule.high) ||
            rule.moderate < 1 || rule.high <= rule.moderate) {
            return {band:'Unclassified',action:'Check the monthly cutoffs in the Disease Catalog before planning by case volume.'};
        }
        const count = Math.round(mean);
        const level = count >= rule.high ? 2 : count >= rule.moderate ? 1 : 0;
        const action = Object.hasOwn(plans,disease) ? plans[disease][level] :
            'No disease-specific checklist is available. Ask the MHO to review local requirements.';
        return {band:['Low','Moderate','High'][level],action};
    }
    return { prediction, sources, preparedness };

});
