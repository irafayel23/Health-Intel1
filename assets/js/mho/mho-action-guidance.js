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
        const reason = view.disease + ': about ' + count + (count === 1 ? ' estimated case for ' : ' estimated cases for ') + month + '.';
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

    // Proposed operational checks. Local volume bands do not set clinical urgency.
    // Each row contains supplies or space, a reporting check, and coordination.
    const plans = {
        Cough: [
            ['Check masks, tissues, soap and working thermometers at intake.',
             'Count new cough visits separately from return visits.',
             'Confirm who refills the intake station and flags unusual patterns to the MHO.'],
            ['Compare mask and tissue stocks with recent use. Request any shortfall.',
             'Check which clinic days have the most cough visits.',
             'Ask the nurse to review waiting space and assign refill duties on busy days.'],
            ['Check reserve masks, hygiene supplies and space for another intake point.',
             'Verify the rise against visit logs and check for duplicate entries.',
             'Bring confirmed counts and staffing gaps to the MHO for a capacity review.']
        ],
        URTI: [
            ['Check soap, hand towels and airflow in the waiting area.',
             'Review new URTI entries for duplicate consultations.',
             'Confirm the waiting area cleaning schedule with station staff.'],
            ['Restock hand hygiene stations and check ventilation before busy sessions.',
             'Compare URTI visits by clinic day with the previous reporting period.',
             'Ask the nurse to review seating and patient flow at peak times.'],
            ['Check reserve hygiene supplies and identify extra waiting space.',
             'Reconcile URTI totals with the consultation register and flag unusual increases.',
             'Review extra intake coverage and ventilation needs with the MHO.']
        ],
        ARI: [
            ['Check respiratory assessment equipment and referral forms.',
             'Review open ARI referrals for missing updates.',
             'Verify the receiving facility and transport contact list.'],
            ['Check pulse oximeters, spare batteries and referral paperwork.',
             'Review referral turnaround times and pending acknowledgments.',
             'Confirm assessment coverage and transport availability with the nurse.'],
            ['Check backup equipment and identify gaps in assessment space.',
             'Reconcile consultation and referral logs before estimating extra workload.',
             'Ask the MHO to review staffing and transport arrangements with receiving facilities.']
        ],
        Influenza: [
            ['Check masks, tissues and current influenza prevention materials.',
             'Review recent influenza entries for missing dates or duplicate reports.',
             'Verify the local outreach schedule with the immunization team.'],
            ['Compare respiratory supply stocks with recent consumption.',
             'Check whether recorded influenza visits are concentrated on particular days.',
             'Coordinate prevention reminders and review consultation slots with the nurse.'],
            ['Review reserve masks and space for additional respiratory consultations.',
             'Verify changes in influenza counts against the case register.',
             'Discuss additional clinic coverage and outreach needs with the MHO.']
        ],
        'Acute Gastroenteritis': [
            ['Check expiry dates on oral rehydration supplies and access to safe water.',
             'Review the register for missing dates and duplicate entries.',
             'Confirm who maintains drinking water and handwashing stations.'],
            ['Review stocks of oral rehydration salts, clean water and cups.',
             'Check for changes in recorded visits by date and area.',
             'Report stock gaps to the nurse and confirm sanitation team contacts.'],
            ['Check reserve rehydration supplies and available assessment space.',
             'Verify any unusual concentration of cases against source reports.',
             'Ask the MHO and sanitation team to review confirmed patterns and supply needs.']
        ],
        Hypertension: [
            ['Test the blood pressure monitor and check cuff sizes.',
             'Separate scheduled follow-ups from new hypertension cases.',
             'Confirm the next blood pressure check session with the nurse.'],
            ['Prepare suitable cuffs, spare batteries and recording sheets.',
             'Compare booked follow-ups with available appointment slots.',
             'Ask clinic staff to review coverage for the busiest sessions.'],
            ['Check backup monitors, cuffs and seating for additional checks.',
             'Reconcile the case register with return visits to avoid double counting.',
             'Review extra appointment slots and staffing with the MHO.']
        ],
        Vertigo: [
            ['Check that paths to consultation rooms are clear and seating is accessible.',
             'Review return dates recorded for vertigo consultations.',
             'Confirm who can assist residents moving between rooms.'],
            ['Reserve accessible seating near the assessment area and check handrails.',
             'Review appointment times for overlapping requests for assistance.',
             'Arrange staff coverage for assisted movement during busy sessions.'],
            ['Check additional seating, accessible routes and assessment capacity.',
             'Compare confirmed visits with available assisted consultation slots.',
             'Ask the MHO to review staff coverage and referral support.']
        ],
        'All types of skin disease': [
            ['Check lighting, privacy screens and clean examination supplies.',
             'Check that the recorded condition matches the selected category.',
             'Confirm availability of private examination space with the nurse.'],
            ['Check glove stocks and clean supplies against recent use.',
             'Group confirmed records by condition before estimating supply needs.',
             'Review private consultation slots and referral availability with clinic staff.'],
            ['Review reserve examination supplies and additional private rooms.',
             'Check which recorded conditions account for changes in visit volume.',
             'Bring verified counts and examination capacity gaps to the MHO.']
        ],
        'Fever unknown origin': [
            ['Check thermometers, batteries and cleaning supplies.',
             'Look for missing assessment dates and pending classification updates.',
             'Verify the contact list for unexplained fever referrals.'],
            ['Prepare clean thermometers, assessment forms and referral paperwork.',
             'Check for unresolved referrals and reports awaiting clarification.',
             'Confirm the receiving clinician’s schedule with the health station.'],
            ['Check backup thermometers and space for additional assessments.',
             'Reconcile unresolved records with follow-up diagnoses before counting new cases.',
             'Ask the MHO to review confirmed reports, assessment coverage and referral capacity.']
        ],
        'Infection all types': [
            ['Check hand hygiene supplies and case review forms.',
             'Check for duplicate reports and missing condition details.',
             'Route unclear classifications to the MHO for review.'],
            ['Review hygiene supplies against current use at each intake point.',
             'Group confirmed entries by diagnosis to identify changing workloads.',
             'Discuss verified supply gaps with the nurse before requesting materials.'],
            ['Review reserve prevention supplies and clinic space against actual demand.',
             'Verify which diagnoses account for the increase and check reporting completeness.',
             'Coordinate a review of staffing and condition-specific needs with the MHO.']
        ]
    };
    function tasksForBand(disease,band) {
        const index=['Low','Moderate','High'].indexOf(band);
        return index>=0 && Object.hasOwn(plans,disease) ? plans[disease][index] : null;
    }
    function preparedness(disease, mean, rule) {
        if (!Number.isFinite(mean) || mean < 0) return null;
        if (!Number.isInteger(rule?.moderate) || !Number.isInteger(rule.high) ||
            rule.moderate < 1 || rule.high <= rule.moderate) {
            return {band:'Unclassified',action:'Check the monthly cutoffs in the Disease Catalog before planning by case volume.'};
        }
        const count = Math.round(mean);
        const level = count >= rule.high ? 2 : count >= rule.moderate ? 1 : 0;
        const tasks = tasksForBand(disease,['Low','Moderate','High'][level]);
        const action = tasks ? tasks.join(' ') : 'No disease-specific checklist is available. Ask the MHO to review local requirements.';
        return {band:['Low','Moderate','High'][level],action,tasks};
    }
    return { prediction, sources, preparedness, tasksForBand };

});
