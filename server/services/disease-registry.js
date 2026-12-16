const { invalid, plain, respond } = require('./service-errors');
const { transaction } = require('./database-transaction');
const { archiveHandler } = require('./record-archive');
const bands = require('./catalog-bands');

function createDiseaseRegistryHandlers(db) {
    return {
        archiveDisease: archiveHandler(db, 'disease_registry', true),
        restoreDisease: archiveHandler(db, 'disease_registry', false),
        async thresholds(req,res){
            try {
                const only=req.body.actionsOnly===true;
                let rule=only?{actions:req.body.actions}:bands.validate(req.body);
                await bands.prepare(db,rule);
                await transaction(db,async c=>{
                    const [rows]=await c.execute("SELECT id FROM disease_registry WHERE id=? AND is_archived=0 AND status='Active' FOR UPDATE",[req.params.id]);
                    if(!rows.length)throw invalid('Choose an active disease.',404);
                    if(only){
                        const effective=require('./monthly-data').currentMonth();
                        const current=(await bands.catalog(c,effective)).find(d=>d.id===rows[0].id)?.bands;
                        if(!current)throw invalid('Set monthly thresholds before adding actions.');
                        if((current.id??null)!==req.body.version)throw invalid('Disease settings changed. Reopen the disease and try again.',409);
                        if(!Object.hasOwn(req.body,'actions'))throw invalid('Provide recommended actions.');
                        rule={...bands.validate({...current,effective,actions:req.body.actions}),actionsOnly:true};
                    }
                    await bands.save(c,rows[0].id,rule,req.user.system_id);
                },'disease-registry');
                res.json({success:true});
            }catch(error){respond(res,error,req.body?.actionsOnly?'Recommended actions could not be saved. Your thresholds are unchanged.':'Thresholds could not be saved.');}
        },
        async disease(req, res) {
            try {
                const name = plain(req.body.name, 'disease name', 255),
                    classification = plain(req.body.classification === undefined ? 'Standard' : req.body.classification, 'classification', 50);
                // Retain legacy metadata for report compatibility.
                const category = req.body.category === undefined ? 'morbidity' : req.body.category;
                if (['all','all modeled diseases','all study diseases','__proto__','constructor','prototype','__condition_not_listed__'].includes(name.toLowerCase()))throw invalid('Choose a different disease name.');
                if (name.toLowerCase() === 'pending classification')
                    throw invalid(
                        'This name is reserved for unclassified cases. Enter an actual condition name.'
                    );
                if (!['morbidity', 'mortality'].includes(category))
                    throw invalid('Select morbidity or mortality.');
                const rule=bands.validate(req.body.bands);
                await bands.prepare(db,rule);
                await transaction(
                    db,
                    async (connection) => {
                        const [rows] = await connection.execute(
                            'SELECT id FROM disease_registry WHERE LOWER(TRIM(name))=LOWER(?)',
                            [name]
                        );
                        if (rows.length)
                            throw invalid(
                                'This disease name already exists. Review the active or archived catalog.',
                                409
                            );
                        const [created] = await connection.execute(
                            'INSERT INTO disease_registry(name,category,classification) VALUES(?,?,?)',
                            [name, category, classification]
                        );
                        await bands.save(connection,created.insertId,rule,req.user.system_id);
                        await connection.execute(
                            "INSERT INTO system_audit_logs(user_id,role,action,details) VALUES(?,'Admin','Registry Updated',?)",
                            [req.user.system_id, JSON.stringify({summary:`Added disease name ${name} to the catalog.`,target_type:'Registry entry',target_id:String(created.insertId),outcome:'Succeeded',after:{name,category,classification}})]
                        );
                    },
                    'disease-registry'
                );
                res.json({ success: true, message: 'Disease name added to catalog.' });
            } catch (e) {
                respond(res, e, 'The disease could not be saved.');
            }
        }
    };
}

function createDiseaseRegistryData(db) {
    return {
        async activeDiseases() {
            const [rows] = await db.execute(
                `SELECT * FROM disease_registry WHERE is_archived = FALSE ORDER BY name ASC`
            );
            return rows;
        },

        async archivedDiseases() {
            const [rows] = await db.execute(
                `SELECT * FROM disease_registry WHERE is_archived = TRUE ORDER BY deleted_at DESC`
            );
            return rows;
        }
    };
}

module.exports = { createDiseaseRegistryHandlers, createDiseaseRegistryData };
