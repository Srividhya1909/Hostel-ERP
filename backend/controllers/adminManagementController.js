const path = require('path');
const fs = require('fs');
const bcrypt = require('bcrypt');
const csvParser = require('csv-parser');
const { readCSV, writeCSV } = require('../services/csvService');
const { cancelStudentRoomAllocation } = require('./roomController');
const { withLock } = require('../services/asyncLock');
const {
  isStaticAdminId,
  saveStaticAdminPasswordHash
} = require('../config/adminCredentials');

const DB = path.join(__dirname, '../database');
const adminCsv = path.join(DB, 'admin.csv');
const FILES = {
  students: path.join(DB, 'students.csv'),
  wardens: path.join(DB, 'warden.csv'),
  security: path.join(DB, 'gatekeeper.csv'),
  registrations: path.join(DB, 'registrations.csv'),
  rooms: path.join(DB, 'rooms.csv'),
  blocks: path.join(DB, 'blocks.csv'),
  departments: path.join(DB, 'departments.csv'),
  roles: path.join(DB, 'roles.csv'),
  permissions: path.join(DB, 'permissions.csv'),
  rolePermissions: path.join(DB, 'role_permissions.csv'),
  config: path.join(DB, 'hostel_config.json'),
  settings: path.join(DB, 'system_settings.json'),
  audit: path.join(DB, 'audit_logs.csv')
};

const HEADERS = {
  blocks: [{id:'block_id',title:'block_id'},{id:'identifier',title:'identifier'},{id:'name',title:'name'},{id:'hostel_type',title:'hostel_type'},{id:'description',title:'description'},{id:'status',title:'status'}],
  departments: [{id:'department_name',title:'department_name'},{id:'status',title:'status'}],
  roles: [{id:'role_id',title:'role_id'},{id:'name',title:'name'},{id:'description',title:'description'},{id:'status',title:'status'}],
  permissions: [{id:'permission_id',title:'permission_id'},{id:'name',title:'name'},{id:'description',title:'description'},{id:'status',title:'status'}],
  audit: [{id:'id',title:'id'},{id:'admin_id',title:'admin_id'},{id:'action',title:'action'},{id:'entity',title:'entity'},{id:'entity_id',title:'entity_id'},{id:'details',title:'details'},{id:'created_at',title:'created_at'}],
  rolePermissions: [{id:'role_id',title:'role_id'},{id:'permission_id',title:'permission_id'},{id:'status',title:'status'}],
};

function safe(row) { const { password, ...rest } = row || {}; return rest; }
function clean(v) { return v === undefined || v === null ? '' : String(v).trim(); }
function readAdminCsvColumns(filePath) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(filePath)) {
      return resolve({ columns: [], records: [] });
    }

    const columns = [];
    const records = [];
    fs.createReadStream(filePath, { encoding: 'utf8' })
      .pipe(csvParser({
        mapHeaders: ({ header, index }) => {
          const title = String(header || '').replace(/^\uFEFF/, '');
          const column = {
            id: `__admin_column_${index}`,
            title,
            name: title.trim()
          };
          columns[index] = column;
          return column.id;
        }
      }))
      .on('data', data => {
        const record = {};
        columns.forEach(column => {
          record[column.id] = clean(data[column.id]);
        });
        if (Object.values(record).some(Boolean)) {
          records.push(record);
        }
      })
      .on('end', () => resolve({ columns, records }))
      .on('error', reject);
  });
}
function adminCsvValue(columns, record, name) {
  const column = [...columns].reverse().find(item => item.name === name);
  return column ? clean(record[column.id]) : '';
}
function setAdminCsvValue(columns, records, rowIndex, name, value) {
  let column = [...columns].reverse().find(item => item.name === name);
  if (!column) {
    column = {
      id: `__admin_column_${columns.length}`,
      title: name,
      name
    };
    columns.push(column);
    records.forEach(record => {
      record[column.id] = '';
    });
  }
  records[rowIndex][column.id] = value;
}
function findAdminCsvRecord(columns, records, authenticatedAdmin) {
  const adminId = clean(authenticatedAdmin?.admin_id).toLowerCase();
  const email = clean(authenticatedAdmin?.email).toLowerCase();
  if (!adminId && !email) return -1;

  return records.findIndex(record =>
    adminId
      ? adminCsvValue(columns, record, 'admin_id').toLowerCase() === adminId
      : adminCsvValue(columns, record, 'email').toLowerCase() === email
  );
}
function safeAdminProfile(columns, record) {
  return {
    admin_id: adminCsvValue(columns, record, 'admin_id'),
    full_name: adminCsvValue(columns, record, 'full_name'),
    designation: adminCsvValue(columns, record, 'designation'),
    shift: adminCsvValue(columns, record, 'shift'),
    email: adminCsvValue(columns, record, 'email'),
    phone_no: adminCsvValue(columns, record, 'phone_no'),
    status: adminCsvValue(columns, record, 'status'),
    created_at: adminCsvValue(columns, record, 'created_at')
  };
}
function preserveHeaders(rows, fallbackHeaders) {
  const keys = [];
  fallbackHeaders.forEach(header => {
    if (!keys.includes(header.id)) keys.push(header.id);
  });
  rows.forEach(row => Object.keys(row || {}).forEach(key => {
    if (!keys.includes(key)) keys.push(key);
  }));
  return keys.map(key => ({ id: key, title: key }));
}
function snapshotFile(filePath) {
  return fs.existsSync(filePath) ? fs.readFileSync(filePath) : null;
}
function restoreFile(filePath, snapshot) {
  if (snapshot === null) {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } else {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, snapshot);
  }
}
async function ensureFile(key) {
  if (key === 'config' || key === 'settings') {
    if (!fs.existsSync(FILES[key])) fs.writeFileSync(FILES[key], JSON.stringify({}, null, 2));
    return;
  }
  if (!fs.existsSync(FILES[key])) await writeCSV(FILES[key], HEADERS[key], []);
}
async function logAudit(adminId, action, entity, entityId, details) {
  await ensureFile('audit');
  const rows = await readCSV(FILES.audit);
  rows.unshift({ id: `AUD-${Date.now()}`, admin_id: adminId, action, entity, entity_id: entityId || '', details: details || '', created_at: new Date().toISOString() });
  await writeCSV(FILES.audit, HEADERS.audit, rows.slice(0, 2000));
}

function identityKey(entity, row) {
  return entity === 'students' ? (row.admission_no || row.roll_no) :
    entity === 'wardens' ? row.employee_id :
    entity === 'security' ? row.gatekeeper_id :
    entity === 'departments' ? row.department_name :
    entity === 'rooms' ? row.room_id : row[`${entity.slice(0,-1)}_id`] || row.id;
}

async function listUsers(entity) {
  const rows = await readCSV(FILES[entity]);
  return rows.map(safe);
}

async function readDepartments() {
  await ensureFile('departments');
  const records = await readCSV(FILES.departments);
  const rows = records.map(row => ({
    department_name: clean(row.department_name || row.name),
    status: clean(row.status) || 'Active'
  }));
  const names = new Set();

  for (const row of rows) {
    const name = row.department_name.toLowerCase();
    if (!name) throw new Error('Department records must have a department name.');
    if (names.has(name)) throw new Error(`Duplicate department name found: ${row.department_name}`);
    names.add(name);
  }

  const contents = fs.readFileSync(FILES.departments, 'utf8');
  const headers = contents.split(/\r?\n/, 1)[0].replace(/^\uFEFF/, '').split(',');
  const needsMigration = headers.join(',') !== 'department_name,status' ||
    records.some(row =>
      Object.keys(row).join(',') !== 'department_name,status' ||
      row.department_name !== clean(row.department_name || row.name) ||
      row.status !== (clean(row.status) || 'Active')
    );

  if (needsMigration) await writeCSV(FILES.departments, HEADERS.departments, rows);
  return rows;
}

async function listDepartments() {
  return withLock('departments', readDepartments);
}

async function getManagement(req, res) {
  try {
    await ensureFile('rolePermissions');
    const [students, wardens, security, rooms, blocks, departments, roles, permissions, rolePermissions, audit] = await Promise.all([
      listUsers('students'), listUsers('wardens'), listUsers('security'), listUsers('rooms'),
      listUsers('blocks'), listDepartments(), listUsers('roles'), listUsers('permissions'), listUsers('rolePermissions'), listUsers('audit')
    ]);
    let config = {}, settings = {};
    try { config = JSON.parse(fs.readFileSync(FILES.config, 'utf8')); } catch {}
    try { settings = JSON.parse(fs.readFileSync(FILES.settings, 'utf8')); } catch {}
    res.json({ success:true, students, wardens, security, rooms, blocks, departments, roles, permissions, rolePermissions, config, settings, audit });
  } catch (e) { console.error(e); res.status(500).json({success:false,message:'Unable to load admin management data.'}); }
}

async function toggleUser(req, res) {
  try {
    const { entity, id } = req.params;
    if (!FILES[entity] || !['students','wardens','security'].includes(entity)) return res.status(400).json({success:false,message:'Unsupported user type.'});
    const rows = await readCSV(FILES[entity]);
    const row = rows.find(r => String(identityKey(entity,r)).toLowerCase() === String(id).toLowerCase());
    if (!row) return res.status(404).json({success:false,message:'User not found.'});
    const current = String(row.status || 'Active').toLowerCase();
    row.status = current === 'inactive' ? 'Active' : 'Inactive';
    await writeCSV(FILES[entity], Object.keys(rows[0] || row).map(k=>({id:k,title:k})), rows);
    await logAudit(req.admin.admin_id, row.status === 'Active' ? 'ACTIVATE' : 'DEACTIVATE', entity, id, `Account changed to ${row.status}`);
    res.json({success:true,status:row.status,user:safe(row)});
  } catch(e){ console.error(e); res.status(500).json({success:false,message:'Unable to change account status.'}); }
}

async function saveEntity(req,res){
  try{
    const entity=req.params.entity;
    if(!['blocks','departments','roles','permissions','rooms'].includes(entity)) return res.status(400).json({success:false,message:'Unsupported entity.'});
    if(entity==='departments'){
      const departmentName=clean(req.body?.department_name);
      const originalName=clean(req.body?.original_department_name);
      if(!departmentName) return res.status(400).json({success:false,message:'Department name is required.'});
      const result=await withLock('departments',async()=>{
        const rows=await readDepartments();
        const idx=originalName
          ? rows.findIndex(row=>row.department_name.toLowerCase()===originalName.toLowerCase())
          : -1;
        if(originalName && idx<0) return {status:404,body:{success:false,message:'Department not found.'}};
        if(rows.some((row,index)=>index!==idx&&row.department_name.toLowerCase()===departmentName.toLowerCase())){
          return {status:409,body:{success:false,message:'A department with this name already exists.'}};
        }
        const status=clean(req.body?.status)||(idx>=0?rows[idx].status:'Active');
        if(!['Active','Inactive'].includes(status)) return {status:400,body:{success:false,message:'Department status must be Active or Inactive.'}};
        const item={department_name:departmentName,status};
        if(idx>=0) rows[idx]=item; else rows.push(item);
        await writeCSV(FILES.departments,HEADERS.departments,rows);
        await logAudit(req.admin.admin_id,idx>=0?'UPDATE':'CREATE','departments',departmentName,JSON.stringify(item));
        return {status:200,body:{success:true,item}};
      });
      return res.status(result.status).json(result.body);
    }
    await ensureFile(entity);
    const rows=await readCSV(FILES[entity]);
    const data={}; Object.keys(req.body||{}).forEach(k=>data[k]=clean(req.body[k]));
    const key = entity==='rooms' ? 'room_id' : `${entity.slice(0,-1)}_id`;
    if(!data[key]) data[key]=`${entity.slice(0,-1).toUpperCase()}-${Date.now()}`;
    data.status=data.status||'Active';
    const idx=rows.findIndex(r=>String(r[key]).toLowerCase()===String(data[key]).toLowerCase());
    if(idx>=0) rows[idx]={...rows[idx],...data}; else rows.push(data);
    await writeCSV(FILES[entity], Object.keys(rows[0]||data).map(k=>({id:k,title:k})), rows);
    await logAudit(req.admin.admin_id, idx>=0?'UPDATE':'CREATE', entity, data[key], JSON.stringify(safe(data)));
    res.json({success:true,item:safe(data)});
  }catch(e){console.error(e);res.status(500).json({success:false,message:'Unable to save data.'});}
}
async function deleteWarden(req, res) {
  try {
    const id = clean(req.params.id).toLowerCase();
    let removed;
    await withLock('wardens', async () => {
      const rows = await readCSV(FILES.wardens);
      removed = rows.find(w => clean(w.employee_id).toLowerCase() === id);
      if (!removed) return;
      const columns = Object.keys(rows[0]).map(k => ({ id: k, title: k }));
      await writeCSV(FILES.wardens, columns, rows.filter(w => w !== removed));
    });
    if (!removed) return res.status(404).json({ success: false, message: 'Warden not found.' });

    await logAudit(req.admin.admin_id, 'DELETE', 'wardens', removed.employee_id, `Warden ${removed.full_name} permanently deleted`);
    res.json({ success: true, message: 'Warden account deleted. Past records were kept.' });
  } catch (error) {
    console.error('Delete warden error:', error);
    res.status(500).json({ success: false, message: 'Unable to delete warden.' });
  }
}

async function saveConfig(req,res){
  try{ const key=req.params.type; if(!['config','settings'].includes(key)) return res.status(400).json({success:false,message:'Invalid settings type.'}); fs.writeFileSync(FILES[key],JSON.stringify(req.body||{},null,2)); await logAudit(req.admin.admin_id,'UPDATE',key,'',JSON.stringify(req.body||{})); res.json({success:true,data:req.body||{}}); }catch(e){console.error(e);res.status(500).json({success:false,message:'Unable to save settings.'});}
}

async function deleteEntity(req,res){
  try{
    const entity=req.params.entity;
    if(!['blocks','departments','roles','permissions','rooms'].includes(entity)) return res.status(400).json({success:false,message:'Unsupported entity.'});
    if(entity==='departments'){
      const result=await withLock('departments',async()=>{
        const rows=await readDepartments();
        const idx=rows.findIndex(row=>row.department_name.toLowerCase()===String(req.params.id).toLowerCase());
        if(idx<0) return {status:404,body:{success:false,message:'Record not found.'}};
        const [deleted]=rows.splice(idx,1);
        await writeCSV(FILES.departments,HEADERS.departments,rows);
        await logAudit(req.admin.admin_id,'DELETE',entity,deleted.department_name,'Record deleted');
        return {status:200,body:{success:true}};
      });
      return res.status(result.status).json(result.body);
    }
    const rows=await readCSV(FILES[entity]);
    const key=entity==='rooms'?'room_id':`${entity.slice(0,-1)}_id`;
    const next=rows.filter(r=>String(r[key]).toLowerCase()!==String(req.params.id).toLowerCase());
    if(next.length===rows.length)return res.status(404).json({success:false,message:'Record not found.'});
    await writeCSV(FILES[entity],Object.keys(rows[0]||{}).map(k=>({id:k,title:k})),next);
    await logAudit(req.admin.admin_id,'DELETE',entity,req.params.id,'Record deleted');
    res.json({success:true});
  }catch(e){console.error(e);res.status(500).json({success:false,message:'Unable to delete record.'});}
}

async function updateRolePermissions(req,res){
  try {
    await ensureFile('rolePermissions');
    const roleId=String(req.body.role_id||'').trim(); const permissions=Array.isArray(req.body.permissions)?req.body.permissions.map(String):[];
    if(!roleId)return res.status(400).json({success:false,message:'Role ID is required.'});
    const roles=await readCSV(FILES.roles); if(!roles.some(r=>String(r.role_id).toLowerCase()===roleId.toLowerCase()))return res.status(404).json({success:false,message:'Role not found.'});
    const all=await readCSV(FILES.rolePermissions); const next=all.filter(x=>String(x.role_id).toLowerCase()!==roleId.toLowerCase());
    permissions.forEach(pid=>next.push({role_id:roleId,permission_id:pid,status:'Active'}));
    await writeCSV(FILES.rolePermissions,HEADERS.rolePermissions,next);
    await logAudit(req.admin.admin_id,'UPDATE','role_permissions',roleId,`Assigned ${permissions.length} permissions to role`);
    res.json({success:true,role_id:roleId,permissions});
  } catch(e){console.error(e);res.status(500).json({success:false,message:'Unable to update role permissions.'});}
}

async function assignStudentToRoom(req,res){
  try {
    const roomId=String(req.params.id||'').trim();
    const admission=String(req.body.roll_no||'').trim();
    if(!roomId||!admission)return res.status(400).json({success:false,message:'Room ID and student admission number are required.'});
    const rooms=await readCSV(FILES.rooms); const room=rooms.find(r=>String(r.room_id).toLowerCase()===roomId.toLowerCase());
    if(!room)return res.status(404).json({success:false,message:'Room not found.'});
    const students=await readCSV(FILES.students); const student=students.find(r=>String(r.admission_no).toLowerCase()===admission.toLowerCase());
    if(!student)return res.status(404).json({success:false,message:'Student not found.'});
    const capacity=parseInt(room.capacity||0,10); const occupied=parseInt(room.occupied||0,10);
    if(capacity && occupied>=capacity && String(student.room_no||'')!==roomId)return res.status(400).json({success:false,message:'Room is already full.'});
    student.room_no=roomId;
    if(String(student.status||'').toLowerCase()==='inactive')return res.status(400).json({success:false,message:'Cannot assign an inactive student.'});
    const studentHeaders=Object.keys(students[0]||student).map(k=>({id:k,title:k}));
    await writeCSV(FILES.students,studentHeaders,students);
    if(String(room.occupants||'').split('|').filter(Boolean).indexOf(admission)<0){room.occupants=room.occupants?`${room.occupants}|${admission}`:admission;room.occupied=String(occupied+1);}
    if(capacity && parseInt(room.occupied,10)>=capacity)room.status='Full'; else if(parseInt(room.occupied,10)>0 && String(room.status).toLowerCase()==='available')room.status='Partially Filled';
    await writeCSV(FILES.rooms,Object.keys(rooms[0]||room).map(k=>({id:k,title:k})),rooms);
    await logAudit(req.admin.admin_id,'ASSIGN','rooms',roomId,`Student ${admission} assigned to room`);
    res.json({success:true,room,user:safe(student)});
  } catch(e){console.error(e);res.status(500).json({success:false,message:'Unable to assign student to room.'});}
}

async function cancelRoomAllocation(req, res) {
  try {
    const { student, room, notificationSent } = await cancelStudentRoomAllocation(
      req.params.studentId,
      req.params.roomId,
      'the Admin',
      'Room allocation removed by Admin'
    );
    await logAudit(
      req.admin.admin_id,
      'VACATE',
      'rooms',
      room,
      `Student ${student.admission_no || student.roll_no} removed from room`
    );
    return res.json({
      success: true,
      message: 'Room allocation cancelled successfully.',
      student,
      room,
      notificationSent
    });
  } catch (error) {
    if (!error.statusCode || error.statusCode >= 500) {
      console.error('Admin room allocation cancellation error:', error);
    }
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode ? error.message : 'Room allocation could not be cancelled.'
    });
  }
}

async function saveInfrastructureBlock(req, res) {
  try {
    const existing = (await readCSV(FILES.blocks)).filter(row =>
      clean(row.block_id) || clean(row.identifier) || clean(row.name)
    );
    const data = {
      identifier: clean(req.body.identifier).toUpperCase(),
      name: clean(req.body.name),
      hostel_type: clean(req.body.hostel_type),
      description: clean(req.body.description),
      status: clean(req.body.status) || 'Active'
    };
    if (!data.identifier || !data.name || !data.hostel_type) {
      return res.status(400).json({ success: false, message: 'Block identifier, name and hostel type are required.' });
    }
    if (!['Boys Hostel', 'Girls Hostel'].includes(data.hostel_type)) {
      return res.status(400).json({ success: false, message: 'Hostel type must be Boys Hostel or Girls Hostel.' });
    }
    if (!/^[A-Z0-9_-]+$/i.test(data.identifier)) {
      return res.status(400).json({ success: false, message: 'Block identifier may contain only letters, numbers, hyphens and underscores.' });
    }
    const duplicate = existing.find(row =>
      String(row.identifier || '').toUpperCase() === data.identifier &&
      String(row.block_id || '').toLowerCase() !== String(req.params.id || '').toLowerCase()
    );
    if (duplicate) {
      return res.status(409).json({ success: false, message: `Block identifier ${data.identifier} already exists.` });
    }

    await withLock('infrastructure-management', async () => {
      const blocks = (await readCSV(FILES.blocks)).filter(row =>
        clean(row.block_id) || clean(row.identifier) || clean(row.name)
      );
      const rooms = (await readCSV(FILES.rooms)).filter(row => clean(row.room_id));
      const blockId = clean(req.params.id);
      const idx = blockId
        ? blocks.findIndex(row => String(row.block_id).toLowerCase() === blockId.toLowerCase())
        : -1;
      if (blockId && idx === -1) {
        const error = new Error('Block not found.');
        error.statusCode = 404;
        throw error;
      }
      const previousIdentifier = idx >= 0 ? clean(blocks[idx].identifier || blocks[idx].block_id).toUpperCase() : '';
      const roomUpdates = idx >= 0
        ? rooms.map(room => String(room.block).toUpperCase() === previousIdentifier
          ? {
            ...room,
            block: data.identifier,
            hostel_type: data.hostel_type
          }
          : room)
        : rooms;
      data.block_id = idx >= 0 ? blocks[idx].block_id : `BLK-${data.identifier}`;
      if (idx >= 0) blocks[idx] = { ...blocks[idx], ...data };
      else blocks.push(data);
      await writeCSV(FILES.blocks, preserveHeaders(blocks, HEADERS.blocks), blocks);
      await writeCSV(FILES.rooms, preserveHeaders(roomUpdates, [
        { id: 'room_id', title: 'room_id' },
        { id: 'block', title: 'block' },
        { id: 'floor', title: 'floor' },
        { id: 'capacity', title: 'capacity' },
        { id: 'occupied', title: 'occupied' },
        { id: 'status', title: 'status' },
        { id: 'maintenance', title: 'maintenance' },
        { id: 'occupants', title: 'occupants' },
        { id: 'hostel_type', title: 'hostel_type' }
      ]), roomUpdates);
    });

    await logAudit(req.admin.admin_id, req.params.id ? 'UPDATE' : 'CREATE', 'blocks', req.params.id || data.block_id, `Block ${data.identifier} saved`);
    return res.json({ success: true, item: data });
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
    console.error('Save infrastructure block error:', error);
    return res.status(500).json({ success: false, message: 'Unable to save block.' });
  }
}

async function deleteInfrastructureBlock(req, res) {
  try {
    const blockId = clean(req.params.id);
    if (!blockId) return res.status(400).json({ success: false, message: 'Block ID is required.' });
    let result;
    await withLock('infrastructure-management', async () => {
      const blockSnapshots = {
        blocks: snapshotFile(FILES.blocks),
        rooms: snapshotFile(FILES.rooms),
        students: snapshotFile(FILES.students),
        registrations: snapshotFile(FILES.registrations)
      };
      try {
        const blocks = await readCSV(FILES.blocks);
        const idx = blocks.findIndex(row =>
          String(row.block_id).toLowerCase() === blockId.toLowerCase() ||
          String(row.identifier).toLowerCase() === blockId.toLowerCase()
        );
        if (idx === -1) {
          const error = new Error('Block not found.');
          error.statusCode = 404;
          throw error;
        }
        const block = blocks[idx];
        const identifier = clean(block.identifier || block.block_id).toUpperCase();
        const rooms = await readCSV(FILES.rooms);
        const deletedRooms = rooms.filter(room => String(room.block).toUpperCase() === identifier);
        const deletedRoomIds = deletedRooms.map(room => String(room.room_id).toUpperCase());
        const students = await readCSV(FILES.students);
        const registrations = fs.existsSync(FILES.registrations) ? await readCSV(FILES.registrations) : [];
        let affected = 0;
        await rememberDeletedRooms(students, deletedRooms, req.admin);
        students.forEach(student => {
          if (deletedRoomIds.includes(String(student.room_no || '').trim().toUpperCase())) {
            student.room_no = 'Not Allocated';
            affected++;
          }
        });
        registrations.forEach(student => {
          if (deletedRoomIds.includes(String(student.room_no || '').trim().toUpperCase())) {
            student.room_no = 'Not Allocated';
          }
        });
        const remainingRooms = rooms.filter(room => String(room.block).toUpperCase() !== identifier);
        const remainingBlocks = blocks.filter((_, rowIndex) => rowIndex !== idx);
        await writeCSV(FILES.blocks, preserveHeaders(remainingBlocks, HEADERS.blocks), remainingBlocks);
        await writeCSV(FILES.rooms, preserveHeaders(remainingRooms, Object.keys(remainingRooms[0] || {}).map(id => ({ id, title: id }))), remainingRooms);
        await writeCSV(FILES.students, preserveHeaders(students, Object.keys(students[0] || {}).map(id => ({ id, title: id }))), students);
        if (fs.existsSync(FILES.registrations) || registrations.length) {
          await writeCSV(FILES.registrations, preserveHeaders(registrations, Object.keys(registrations[0] || {}).map(id => ({ id, title: id }))), registrations);
        }
        result = { affectedStudents: affected, affectedRooms: deletedRooms.length };
      } catch (error) {
        restoreFile(FILES.blocks, blockSnapshots.blocks);
        restoreFile(FILES.rooms, blockSnapshots.rooms);
        restoreFile(FILES.students, blockSnapshots.students);
        restoreFile(FILES.registrations, blockSnapshots.registrations);
        throw error;
      }
    });
    await logAudit(req.admin.admin_id, 'DELETE', 'blocks', blockId, `Block deleted; ${result.affectedRooms} rooms and ${result.affectedStudents} student allocations affected`);
    return res.json({ success: true, message: 'Block deleted successfully.', ...result });
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
    console.error('Delete infrastructure block error:', error);
    return res.status(500).json({ success: false, message: 'Unable to delete block.' });
  }
}


async function saveInfrastructureRoom(req, res) {
  try {
    const originalRoomId = clean(req.params.id).toUpperCase();
    const roomId = clean(req.body.room_id || originalRoomId).toUpperCase();
    const block = clean(req.body.block).toUpperCase();
    const floor = clean(req.body.floor);
    const capacity = Number(req.body.capacity);

    if (!roomId || !block || !floor) {
      return res.status(400).json({
        success: false,
        message: 'Room number, block and floor are required.'
      });
    }

    if (!Number.isInteger(capacity) || capacity < 1) {
      return res.status(400).json({
        success: false,
        message: 'Capacity must be a positive integer.'
      });
    }

    let savedRoom;

    await withLock('infrastructure-management', async () => {
      const rooms = (await readCSV(FILES.rooms)).filter(row => clean(row.room_id));
      const blocks = (await readCSV(FILES.blocks)).filter(row =>
        clean(row.block_id) || clean(row.identifier) || clean(row.name)
      );
      const students = (await readCSV(FILES.students)).filter(row =>
        clean(row.roll_no) || clean(row.admission_no) || clean(row.email)
      );
      const registrations = fs.existsSync(FILES.registrations)
        ? (await readCSV(FILES.registrations)).filter(row =>
          clean(row.roll_no) || clean(row.admission_no) || clean(row.email)
        )
        : [];

      const roomSnapshot = snapshotFile(FILES.rooms);
      const studentSnapshot = snapshotFile(FILES.students);
      const registrationSnapshot = snapshotFile(FILES.registrations);

      const blockExists = blocks.some(row =>
        String(row.identifier || '').toUpperCase() === block ||
        (
          !String(row.identifier || '').trim() &&
          String(row.block_id || '').toUpperCase() === block
        )
      );

      const parentBlock = blocks.find(row =>
        String(row.identifier || '').toUpperCase() === block ||
        (
          !String(row.identifier || '').trim() &&
          String(row.block_id || '').toUpperCase() === block
        )
      );

      if (!blockExists) {
        const error = new Error(`Block ${block} does not exist.`);
        error.statusCode = 400;
        throw error;
      }
      if (!['Boys Hostel', 'Girls Hostel'].includes(clean(parentBlock?.hostel_type))) {
        const error = new Error(`Assign a valid hostel type to Block ${block} before adding rooms.`);
        error.statusCode = 400;
        throw error;
      }

      const idx = originalRoomId
        ? rooms.findIndex(row =>
            String(row.room_id || '').trim().toUpperCase() === originalRoomId
          )
        : -1;

      if (originalRoomId && idx === -1) {
        const error = new Error('Original room not found.');
        error.statusCode = 404;
        throw error;
      }

      const duplicate = rooms.some((row, index) =>
        String(row.room_id || '').trim().toUpperCase() === roomId &&
        index !== idx
      );

      if (duplicate) {
        const error = new Error(`Room ${roomId} already exists.`);
        error.statusCode = 409;
        throw error;
      }

      // Preserve existing student allocations when changing the Room ID.
      if (idx >= 0 && originalRoomId !== roomId) {
        students.forEach(student => {
          if (
            String(student.room_no || '').trim().toUpperCase() === originalRoomId
          ) {
            student.room_no = roomId;
          }
        });

        registrations.forEach(student => {
          if (
            String(student.room_no || '').trim().toUpperCase() === originalRoomId
          ) {
            student.room_no = roomId;
          }
        });
      }

      const occupancy = students.filter(student =>
        String(student.room_no || '').trim().toUpperCase() === roomId
      ).length;

      if (capacity < occupancy) {
        const error = new Error(
          `Capacity cannot be reduced below the current occupancy (${occupancy}/${capacity}).`
        );
        error.statusCode = 400;
        throw error;
      }

      if (idx >= 0) {
        rooms[idx] = {
          ...rooms[idx],
          room_id: roomId,
          block,
          hostel_type: parentBlock.hostel_type,
          floor,
          capacity: String(capacity),
          occupied: String(occupancy),
          status:
            String(rooms[idx].maintenance || '').toLowerCase() === 'true'
              ? 'Maintenance'
              : occupancy >= capacity
                ? 'Full'
                : occupancy > 0
                  ? 'Partially Filled'
                  : 'Available'
        };
      } else {
        rooms.push({
          room_id: roomId,
          block,
          hostel_type: parentBlock.hostel_type,
          floor,
          capacity: String(capacity),
          occupied: '0',
          status: 'Available',
          maintenance: 'false',
          occupants: ''
        });
      }

      try {
        await writeCSV(
          FILES.rooms,
          preserveHeaders(rooms, [
            { id: 'room_id', title: 'room_id' },
            { id: 'block', title: 'block' },
            { id: 'floor', title: 'floor' },
            { id: 'capacity', title: 'capacity' },
            { id: 'occupied', title: 'occupied' },
            { id: 'status', title: 'status' },
            { id: 'maintenance', title: 'maintenance' },
            { id: 'occupants', title: 'occupants' },
            { id: 'hostel_type', title: 'hostel_type' }
          ]),
          rooms
        );

        if (idx >= 0 && originalRoomId !== roomId) {
          await writeCSV(
            FILES.students,
            preserveHeaders(students, []),
            students
          );

          if (fs.existsSync(FILES.registrations)) {
            await writeCSV(
              FILES.registrations,
              preserveHeaders(registrations, []),
              registrations
            );
          }
        }
      } catch (writeError) {
        restoreFile(FILES.rooms, roomSnapshot);
        restoreFile(FILES.students, studentSnapshot);
        restoreFile(FILES.registrations, registrationSnapshot);
        throw writeError;
      }

      savedRoom = rooms[idx >= 0 ? idx : rooms.length - 1];
    });

    await logAudit(
      req.admin.admin_id,
      originalRoomId ? 'UPDATE' : 'CREATE',
      'rooms',
      roomId,
      `Room ${roomId} saved with capacity ${capacity}`
    );
try {
  const action = originalRoomId ? 'Updated' : 'Added';
  const renamed = originalRoomId && originalRoomId !== roomId ? ` Previous room number: ${originalRoomId}.` : '';
  await notifyWardens(savedRoom, `Room ${action}`,
    `Room ${roomId} in ${savedRoom.hostel_type} was ${action.toLowerCase()} by the Admin. Block: ${block}. Floor: ${floor}. Capacity: ${capacity}.${renamed}`);
} catch (error) {
  console.error('Room saved, but warden notification failed:', error);
}
    return res.json({ success: true, item: savedRoom });

  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message
      });
    }

    console.error('Save infrastructure room error:', error);

    return res.status(500).json({
      success: false,
      message: 'Unable to save room.'
    });
  }
}
async function notifyWardens(room, title, message) {
  const hostel = clean(room.hostel_type);
  const wardens = (await readCSV(FILES.wardens)).filter(w =>
    hostel && clean(w.employee_id) &&
    clean(w.department).toLowerCase() === hostel.toLowerCase()
  );
  if (!wardens.length) return;

  const file = path.join(DB, 'notifications.csv');
  const rows = await readCSV(file);
  let id = rows.reduce((max, n) => Math.max(max, parseInt(n.id, 10) || 0), 0);

  const added = wardens.map(w => ({
    id: String(++id),
    type: 'info',
    title,
    text: message,
    time: new Date().toISOString(),
    read: 'false',
    roll: clean(w.employee_id),
    audience: 'warden'
  }));

  const all = [...added, ...rows];
  const columns = ['id', 'type', 'title', 'text', 'time', 'read', 'roll', 'audience'].map(c => ({ id: c, title: c }));
  await writeCSV(file, preserveHeaders(all, columns), all);
}
// Keep the old room of students before it is replaced by "Not Allocated"
async function rememberDeletedRooms(students, rooms, admin) {
  const file = path.join(DB, 'room_removals.csv');
  const history = await readCSV(file);
  const added = [];
  students.forEach(student => {
    const roomNo = clean(student.room_no).toUpperCase();
    const room = rooms.find(r => clean(r.room_id).toUpperCase() === roomNo);
    if (!room) return;
    added.push({
      removal_id: `REM-${Date.now()}-${added.length + 1}`,
      student_id: student.admission_no || student.roll_no || '',
      roll_no: student.roll_no || '',
      student_name: student.full_name || '',
      room_no: roomNo,
      block: room.block || '',
      reason: 'Room deleted by Admin',
      removed_by_id: admin.admin_id || '',
      removed_by_name: admin.full_name || 'Admin',
      removed_at: new Date().toISOString(),
      status: 'Removed'
    });
  });
  if (!added.length) return;
  const all = [...history, ...added];
  await writeCSV(file, preserveHeaders(all, Object.keys(added[0]).map(id => ({ id, title: id }))), all);
}
async function deleteInfrastructureRoom(req, res) {
  try {
    const roomId = clean(req.params.id).toUpperCase();
    if (!roomId) return res.status(400).json({ success: false, message: 'Room ID is required.' });
    let affected = 0;
    let deletedRoom;
    await withLock('infrastructure-management', async () => {
      const snapshots = {
        rooms: snapshotFile(FILES.rooms),
        students: snapshotFile(FILES.students),
        registrations: snapshotFile(FILES.registrations)
      };
      try {
        const rooms = await readCSV(FILES.rooms);
        deletedRoom = rooms.find(room => String(room.room_id).toUpperCase() === roomId);
if (!deletedRoom) {
          const error = new Error('Room not found.');
          error.statusCode = 404;
          throw error;
        }
        const students = await readCSV(FILES.students);
        const registrations = fs.existsSync(FILES.registrations) ? await readCSV(FILES.registrations) : [];
        await rememberDeletedRooms(students, rooms.filter(r => String(r.room_id).toUpperCase() === roomId), req.admin);
        students.forEach(student => {
          if (String(student.room_no || '').trim().toUpperCase() === roomId) {
            student.room_no = 'Not Allocated';
            affected++;
          }
        });
        registrations.forEach(student => {
          if (String(student.room_no || '').trim().toUpperCase() === roomId) {
            student.room_no = 'Not Allocated';
          }
        });
        const remainingRooms = rooms.filter(room => String(room.room_id).toUpperCase() !== roomId);
        await writeCSV(FILES.rooms, preserveHeaders(remainingRooms, [{ id:'room_id',title:'room_id'},{id:'block',title:'block'},{id:'floor',title:'floor'},{id:'capacity',title:'capacity'},{id:'occupied',title:'occupied'},{id:'status',title:'status'},{id:'maintenance',title:'maintenance'},{id:'occupants',title:'occupants'}]), remainingRooms);
        await writeCSV(FILES.students, preserveHeaders(students, Object.keys(students[0] || {}).map(id => ({ id, title: id }))), students);
        if (fs.existsSync(FILES.registrations) || registrations.length) {
          await writeCSV(FILES.registrations, preserveHeaders(registrations, Object.keys(registrations[0] || {}).map(id => ({ id, title: id }))), registrations);
        }
      } catch (error) {
        restoreFile(FILES.rooms, snapshots.rooms);
        restoreFile(FILES.students, snapshots.students);
        restoreFile(FILES.registrations, snapshots.registrations);
        throw error;
      }
    });
    await logAudit(req.admin.admin_id, 'DELETE', 'rooms', roomId, `Room deleted; ${affected} student allocations moved to Room Not Allocated`);
    try {
  await notifyWardens(deletedRoom, 'Room Deleted',
  `Room ${roomId} in ${deletedRoom.hostel_type} was deleted by the Admin. Students moved to Room Not Allocated: ${affected}.`);
} catch (error) {
  console.error('Room deleted, but warden notification failed:', error);
}
    return res.json({ success: true, message: 'Room deleted successfully.', affectedStudents: affected });
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
    console.error('Delete infrastructure room error:', error);
    return res.status(500).json({ success: false, message: 'Unable to delete room.' });
  }
}

async function report(req,res){
  try{const [students,wardens,security,rooms]=await Promise.all(['students','wardens','security','rooms'].map(e=>readCSV(FILES[e]))); res.json({success:true,report:{generated_at:new Date().toISOString(),students:{total:students.length,active:students.filter(x=>String(x.status).toLowerCase()!=='inactive').length},wardens:{total:wardens.length,active:wardens.filter(x=>String(x.status||'active').toLowerCase()!=='inactive').length},security:{total:security.length,active:security.filter(x=>String(x.status||'active').toLowerCase()!=='inactive').length},rooms:{total:rooms.length,available:rooms.filter(x=>String(x.status).toLowerCase()==='available').length,occupied:rooms.filter(x=>parseInt(x.occupied||0)>0).length}}});}catch(e){console.error(e);res.status(500).json({success:false,message:'Unable to generate report.'});}
}

async function authAudit(req,res){
  try {
    const action = String(req.body.action || '').toUpperCase();
    if (!['LOGIN','LOGOUT'].includes(action)) return res.status(400).json({success:false,message:'Invalid audit action.'});
    const adminId = req.admin?.admin_id || String(req.headers['x-admin-id'] || '');
    await logAudit(adminId, action, 'admin', adminId, `Admin ${action.toLowerCase()}`);
    res.json({success:true});
  } catch(e) {
    console.error(e);
    res.status(500).json({success:false,message:'Unable to write audit log.'});
  }
}

async function getAdminProfile(req, res) {
  if (!req.admin?.admin_id && !req.admin?.email) {
    return res.status(401).json({
      success: false,
      message: 'Admin authentication required.'
    });
  }

  try {
    const { columns, records } = await readAdminCsvColumns(adminCsv);
    const recordIndex = findAdminCsvRecord(columns, records, req.admin);
    if (recordIndex === -1) {
      return res.status(404).json({
        success: false,
        message: 'Admin profile not found.'
      });
    }

    return res.json({
      success: true,
      admin: safeAdminProfile(columns, records[recordIndex])
    });
  } catch (error) {
    console.error('Get admin profile error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Unable to load the admin profile.'
    });
  }
}

async function updateAdminProfile(req, res) {
  if (!req.admin?.admin_id && !req.admin?.email) {
    return res.status(401).json({
      success: false,
      message: 'Admin authentication required.'
    });
  }

  const profile = {
    full_name: clean(req.body?.full_name),
    designation: clean(req.body?.designation),
    shift: clean(req.body?.shift),
    email: clean(req.body?.email),
    phone_no: clean(req.body?.phone_no)
  };
  if (profile.phone_no && !/^\d{10}$/.test(profile.phone_no)) {
    return res.status(400).json({
      success: false,
      message: 'Phone number must be exactly 10 digits.'
    });
  }
  if (!profile.full_name || !profile.email) {
    return res.status(400).json({
      success: false,
      message: 'Full name and email address are required.'
    });
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.email)) {
    return res.status(400).json({
      success: false,
      message: 'Enter a valid email address.'
    });
  }

  if (
    profile.full_name.length > 120 ||
    profile.designation.length > 120 ||
    profile.shift.length > 80 ||
    profile.email.length > 254 ||
    profile.phone_no.length > 50
  ) {
    return res.status(400).json({
      success: false,
      message: 'One or more profile fields exceed the allowed length.'
    });
  }

  try {
    let updatedProfile;
    await withLock('generic-password-reset-store', async () => {
      const { columns, records } = await readAdminCsvColumns(adminCsv);
      const recordIndex = findAdminCsvRecord(columns, records, req.admin);
      if (recordIndex === -1) {
        const error = new Error('Admin profile not found.');
        error.statusCode = 404;
        throw error;
      }

      const duplicateEmail = records.some((record, index) =>
        index !== recordIndex &&
        adminCsvValue(columns, record, 'email').toLowerCase() ===
          profile.email.toLowerCase()
      );
      if (duplicateEmail) {
        const error = new Error('This email address is already assigned to another admin.');
        error.statusCode = 409;
        throw error;
      }

      Object.entries(profile).forEach(([field, value]) =>
        setAdminCsvValue(columns, records, recordIndex, field, value)
      );

      await writeCSV(
        adminCsv,
        columns.map(({ id, title }) => ({ id, title })),
        records
      );
      updatedProfile = safeAdminProfile(columns, records[recordIndex]);
    });

    return res.json({
      success: true,
      message: 'Admin profile updated successfully.',
      admin: updatedProfile
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message
      });
    }

    console.error('Update admin profile error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Unable to update the admin profile.'
    });
  }
}

async function changeAdminPassword(req, res) {
  const adminId = clean(req.admin?.admin_id).toLowerCase();
  const adminEmail = clean(req.admin?.email).toLowerCase();

  if (!adminId && !adminEmail) {
    return res.status(401).json({
      success: false,
      message: 'Admin authentication required.'
    });
  }

  const newPassword = typeof req.body?.newPassword === 'string'
    ? req.body.newPassword
    : '';
  const confirmPassword = typeof req.body?.confirmPassword === 'string'
    ? req.body.confirmPassword
    : '';

  if (!newPassword || !confirmPassword) {
    return res.status(400).json({
      success: false,
      message: 'Both new password fields are required.'
    });
  }

  if (newPassword !== confirmPassword) {
    return res.status(400).json({
      success: false,
      message: 'New password and confirmation do not match.'
    });
  }

  if (
    Buffer.byteLength(newPassword, 'utf8') > 72 ||
    newPassword.length < 8 ||
    !/[a-z]/.test(newPassword) ||
    !/[A-Z]/.test(newPassword) ||
    !/\d/.test(newPassword) ||
    !/[^A-Za-z0-9]/.test(newPassword)
  ) {
    return res.status(400).json({
      success: false,
      message: 'Use 8-72 bytes with uppercase and lowercase letters, a number, and a symbol.'
    });
  }

  try {
    await withLock('generic-password-reset-store', async () => {
      const admins = await readCSV(adminCsv);
      const adminIndex = admins.findIndex(admin =>
        adminId
          ? clean(admin.admin_id).toLowerCase() === adminId
          : clean(admin.email).toLowerCase() === adminEmail
      );

      if (adminIndex === -1) {
        const error = new Error('Admin account not found.');
        error.statusCode = 404;
        throw error;
      }

      const currentAdmin = admins[adminIndex];
      if (clean(currentAdmin.status).toLowerCase() === 'inactive') {
        const error = new Error('Active admin access required.');
        error.statusCode = 403;
        throw error;
      }

      const passwordHash = await bcrypt.hash(newPassword, 10);
      const nextAdmins = admins.map((admin, index) =>
        index === adminIndex
          ? { ...admin, password: passwordHash }
          : admin
      );
      const originalCsv = snapshotFile(adminCsv);
      const isStaticAdmin = isStaticAdminId(
        currentAdmin.admin_id || currentAdmin.email
      );
      const staticPasswordOverride = path.join(
        DB,
        'admin_password_override.json'
      );
      const originalOverride = isStaticAdmin
        ? snapshotFile(staticPasswordOverride)
        : null;

      try {
        await writeCSV(
          adminCsv,
          preserveHeaders(nextAdmins, []),
          nextAdmins
        );

        if (isStaticAdmin) {
          saveStaticAdminPasswordHash(passwordHash);
        }
      } catch (writeError) {
        const rollbackErrors = [];
        if (originalCsv !== null) {
          try {
            restoreFile(adminCsv, originalCsv);
          } catch (rollbackError) {
            rollbackErrors.push(rollbackError);
          }
        }
        if (isStaticAdmin) {
          try {
            restoreFile(staticPasswordOverride, originalOverride);
          } catch (rollbackError) {
            rollbackErrors.push(rollbackError);
          }
        }
        if (rollbackErrors.length) {
          writeError.rollbackError = rollbackErrors;
          console.error(
            'Admin password update rollback errors:',
            rollbackErrors.map(error => error.message)
          );
        }
        throw writeError;
      }
    });

    return res.status(200).json({
      success: true,
      message: 'Password updated successfully.'
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message
      });
    }

    console.error('Change admin password error:', error.message);
    return res.status(500).json({
      success: false,
      message: error.rollbackError
        ? 'Password update failed and the CSV rollback was incomplete. Please verify the admin record.'
        : 'Unable to update the admin password.'
    });
  }
}

module.exports={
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
};