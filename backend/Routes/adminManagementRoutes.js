const express = require('express');
const router = express.Router();
const { readCSV, writeCSV } = require('../services/csvService');
const path = require('path');
const { overview, listWardenApprovals, decideWardenApproval, requestReport } = require('../controllers/adminPortalController');
const {
  getManagement,
  toggleUser,
  saveEntity,
  saveConfig,
  deleteWarden,
  deleteEntity,
  report,
  authAudit,
  getAdminProfile,
  updateAdminProfile,
  changeAdminPassword,
  assignStudentToRoom,
  cancelRoomAllocation,
  updateRolePermissions,
  saveInfrastructureBlock,
  deleteInfrastructureBlock,
  saveInfrastructureRoom,
  deleteInfrastructureRoom
} = require('../controllers/adminManagementController');
const {
    getAdminGrievances,
    adminUpdateGrievanceStatus
} = require('../controllers/grievanceController');
const {
    createGatekeeper,
    updateGatekeeper,
    changeGatekeeperPassword,
    setGatekeeperStatus,
    deleteGatekeeper
} = require('../controllers/adminGatekeeperController');
const adminCsv = path.join(__dirname,'../database/admin.csv');
const { isStaticAdminId, staticAdminRecord } = require('../config/adminCredentials');
const { getReport, downloadReportPdf } = require('../controllers/adminReportsController');
async function requireAdmin(req,res,next){
  try{
    const id=String(req.headers['x-admin-id']||'').trim().toLowerCase();
    if(!id)return res.status(401).json({success:false,message:'Admin authentication required.'});

    // The shared static admin login always has full portal access.
    if(isStaticAdminId(id)){ req.admin=staticAdminRecord(); return next(); }

    const admins=await readCSV(adminCsv); const admin=admins.find(a=>String(a.admin_id).trim().toLowerCase()===id||String(a.email).trim().toLowerCase()===id);
    if(!admin || String(admin.status||'active').toLowerCase()==='inactive') return res.status(403).json({success:false,message:'Active admin access required.'});
    req.admin=admin; next();
  }catch(e){res.status(500).json({success:false,message:'Authentication check failed.'});}
}
router.use(requireAdmin);
router.get('/me', async (req, res) => {
  try {
    const rows = await readCSV(adminCsv);
    const row = rows.find(a => a.admin_id === req.admin.admin_id) || {};
    const { password, ...admin } = { ...req.admin, ...row };
    res.json({ success: true, admin });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, message: 'Unable to load profile.' });
  }
});

router.put('/me', async (req, res) => {
  try {
    const rows = await readCSV(adminCsv);
    const row = rows.find(a => a.admin_id === req.admin.admin_id);
    if (!row) return res.status(404).json({ success: false, message: 'Admin not found in admin.csv.' });

    ['full_name', 'designation', 'shift', 'phone_no'].forEach(key => {
      if (req.body[key] !== undefined) row[key] = String(req.body[key]).trim();
    });
    if (!row.full_name) return res.status(400).json({ success: false, message: 'Name is required.' });

    await writeCSV(adminCsv, Object.keys(row).map(id => ({ id, title: id })), rows);
    res.json({ success: true, message: 'Profile updated.' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, message: 'Unable to update profile.' });
  }
});
router.get('/',getManagement);
router.get('/report',report);
router.get('/overview',overview);
router.get('/warden-approvals',listWardenApprovals);
router.patch('/warden-approvals/:employee_id',decideWardenApproval);
router.get('/reports/requests',requestReport);
router.get('/reports/data', getReport);
router.get('/reports/pdf', downloadReportPdf);
router.get('/grievances', getAdminGrievances);
router.patch('/grievances/:grievance_id', adminUpdateGrievanceStatus);
router.post('/audit/auth',authAudit);
router.patch('/users/:entity/:id/status',toggleUser);
router.get('/profile',getAdminProfile);
router.patch('/profile',updateAdminProfile);
router.patch('/password',changeAdminPassword);
router.post('/gatekeepers',createGatekeeper);
router.put('/gatekeepers/:id',updateGatekeeper);
router.patch('/gatekeepers/:id/password',changeGatekeeperPassword);
router.patch('/gatekeepers/:id/status',setGatekeeperStatus);
router.delete('/gatekeepers/:id',deleteGatekeeper);
router.patch('/rooms/:id/assign',assignStudentToRoom);
router.delete('/rooms/:roomId/allocations/:studentId',cancelRoomAllocation);
router.post('/infrastructure/blocks', saveInfrastructureBlock);
router.put('/infrastructure/blocks/:id', saveInfrastructureBlock);
router.delete('/infrastructure/blocks/:id', deleteInfrastructureBlock);
router.post('/infrastructure/rooms', saveInfrastructureRoom);
router.put('/infrastructure/rooms/:id', saveInfrastructureRoom);
router.delete('/infrastructure/rooms/:id', deleteInfrastructureRoom);
router.put('/role-permissions',updateRolePermissions);
router.post('/entity/:entity',saveEntity);
router.delete('/entity/:entity/:id',deleteEntity);
router.put('/settings/:type',saveConfig);
module.exports=router;