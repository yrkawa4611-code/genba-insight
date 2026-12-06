import { randomUUID } from 'node:crypto';
import { sign } from 'hono/jwt';
import { fingerprint } from '../../apps/api/src/security.ts';

export function memoryDatabase(t, prisma, options = {}) {
  const secret = options.secret ?? process.env.JWT_SECRET;
  const db = Object.fromEntries(['company','user','authSession','userActivation','loginAttempt','auditLog','project','costEntry','calendarEntry'].map(name => [name, []]));
  const writes = [], locks = [];
  const restorers = [];
  function patch(object, key, fn) { const original = object[key]; object[key] = fn; restorers.push(() => { object[key] = original; }); }
  t.after(() => { for (const restore of restorers.reverse()) restore(); });
  const value = item => item instanceof Date ? item.getTime() : item;
  function matches(row, where = {}, model = '') {
    return Object.entries(where).every(([key, expected]) => {
      if (expected === undefined) return true;
      if (key === 'AND') return (Array.isArray(expected) ? expected : [expected]).every(part => matches(row, part, model));
      if (key === 'OR') return expected.some(part => matches(row, part, model));
      if (key === 'NOT') return !matches(row, expected, model);
      if (key === 'companyId_loginId' || key === 'id_companyId') return matches(row, expected, model);
      if (key === 'project') return matches(db.project.find(p => p.id === row.projectId) ?? {}, expected.is ?? expected, 'project');
      if (expected === null || typeof expected !== 'object' || expected instanceof Date) return value(row[key]) === value(expected);
      return Object.entries(expected).every(([op, operand]) => {
        if (op === 'not') return operand && typeof operand === 'object' ? !matches(row, { [key]: operand }, model) : row[key] !== operand;
        if (op === 'in') return operand.includes(row[key]);
        if (op === 'lte') return value(row[key]) <= value(operand);
        if (op === 'lt') return value(row[key]) < value(operand);
        if (op === 'gte') return value(row[key]) >= value(operand);
        if (op === 'gt') return value(row[key]) > value(operand);
        if (op === 'equals') return row[key] === operand;
        throw new Error('unsupported fixture condition '+op);
      });
    });
  }
  function output(model, row, args = {}) {
    const copy = structuredClone(row);
    if (model === 'user' && args.include?.company) copy.company = structuredClone(db.company.find(c => c.id === row.companyId));
    if (model === 'project' && args.include?.costs) copy.costs = db.costEntry.filter(cost => cost.projectId === row.id).map(cost => output('costEntry',cost, typeof args.include.costs === 'object' ? args.include.costs : {}));
    if (model === 'costEntry') {
      if (args.select?.project || args.include?.project) copy.project = structuredClone(db.project.find(p => p.id === row.projectId));
      for (const field of ['laborCount','disposalQuantity','disposalTaxRate']) copy[field] = row[field] == null ? null : { toNumber: () => Number(row[field]) };
    }
    return args.select ? Object.fromEntries(Object.keys(args.select).filter(key => args.select[key]).map(key => [key,copy[key]])) : copy;
  }
  for (const model of Object.keys(db)) {
    const delegate = prisma[model];
    const find = args => {
      let rows = db[model].filter(row => matches(row,args.where,model));
      const order = args.orderBy ? Array.isArray(args.orderBy) ? args.orderBy : [args.orderBy] : [];
      rows.sort((a,b) => { for (const sort of order) for (const [key, direction] of Object.entries(sort)) { const left=value(a[key]),right=value(b[key]); if(left!==right)return (left<right?-1:1)*(direction==='desc'?-1:1); } return 0; });
      if (args.cursor) { const index=rows.findIndex(row => matches(row,args.cursor,model)); rows=index<0?[]:rows.slice(index); }
      if (args.skip) rows=rows.slice(args.skip);
      if (args.take !== undefined) rows=rows.slice(0,args.take);
      return rows;
    };
    patch(delegate,'findMany',async (args = {}) => find(args).map(row=>output(model,row,args)));
    patch(delegate,'findFirst',async (args = {}) => { const row=find(args)[0];return row?output(model,row,args):null; });
    patch(delegate,'findUnique',async (args = {}) => {const row=find(args)[0];return row?output(model,row,args):null;});
    patch(delegate,'findUniqueOrThrow',async (args = {}) => { const row=find(args)[0];if(!row)throw Object.assign(new Error('fixture not found'),{code:'P2025'});return output(model,row,args); });
    patch(delegate,'count',async (args = {}) => find(args).length);
    patch(delegate,'create',async args => {
      const numeric=['company','project','costEntry','calendarEntry'].includes(model);
      const row={
        ...(model==='user'?{passwordHash:null,role:'MEMBER',status:'INVITED'}:{}),
        ...(model==='project'?{profitFinalizedAt:null,taxBasisConfirmed:false,laborUnitPrice:null,targetProfitMargin:null,completedDate:null,name:null,hasAdditionalWork:null}:{}),
        ...(model==='userActivation'?{usedAt:null}:{}),
        ...(model==='auditLog'?{actorType:'USER',actorUserId:null,projectId:null}:{}),
        id:numeric?Math.max(0,...db[model].map(r=>r.id))+1:randomUUID(),createdAt:new Date(),updatedAt:new Date(),...structuredClone(args.data),
      };
      if(model==='user'&&db.user.some(u=>u.companyId===row.companyId&&u.loginId===row.loginId))throw Object.assign(new Error('duplicate'),{code:'P2002'});
      db[model].push(row);writes.push(model+'.create');return output(model,row,args);
    });
    patch(delegate,'update',async args => {const row=find(args)[0];if(!row)throw Object.assign(new Error('fixture not found'),{code:'P2025'});Object.assign(row,structuredClone(args.data),{updatedAt:new Date()});writes.push(model+'.update');return output(model,row,args);});
    patch(delegate,'updateMany',async args => {const rows=find(args);for(const row of rows)Object.assign(row,structuredClone(args.data),{updatedAt:new Date()});if(rows.length)writes.push(model+'.updateMany');return {count:rows.length};});
    const remove = args => {
      const rows=find(args);db[model]=db[model].filter(row=>!rows.includes(row));
      if(model==='project'){for(const row of rows){db.costEntry=db.costEntry.filter(cost=>cost.projectId!==row.id);for(const entry of db.calendarEntry)if(entry.projectId===row.id)entry.projectId=null;}}
      if(rows.length)writes.push(model+'.delete');return rows;
    };
    patch(delegate,'delete',async args => {const row=remove(args)[0];if(!row)throw Object.assign(new Error('fixture not found'),{code:'P2025'});return output(model,row,args);});
    patch(delegate,'deleteMany',async args => ({count:remove(args).length}));
  }
  patch(prisma,'$queryRaw',async (strings,...values) => {
    const sql=strings.join('?');
    if(sql.includes('INSERT INTO "LoginAttempt"')) {
      const [key,ceiling]=values;let row=db.loginAttempt.find(r=>r.key===key);
      if(!row){row={key,count:0,expiresAt:new Date(Date.now()+900000)};db.loginAttempt.push(row);}
      if(row.expiresAt<=new Date()){row.count=0;row.expiresAt=new Date(Date.now()+900000);}
      row.count=Math.min(row.count+1,ceiling);return [{...row}];
    }
    const model=sql.includes('FROM "User"')?'user':sql.includes('FROM "Company"')?'company':'project';
    locks.push({model,id:values[0],companyId:values[1]});
    return db[model].filter(row=>row.id===values[0]&&(values[1]===undefined||row.companyId===values[1])).map(row=>({id:row.id}));
  });
  let tail=Promise.resolve();
  patch(prisma,'$transaction',(work) => {
    const run=tail.then(async()=>{const previous=structuredClone(db),writeCount=writes.length;try{return await work(prisma);}catch(error){Object.assign(db,previous);writes.splice(writeCount);throw error;}});
    tail=run.catch(()=>undefined);return run;
  });
  const addUser = (data = {}) => {
    const user={id:randomUUID(),companyId:1,loginId:'test-user',displayName:'テスト社員',role:'ADMIN',status:'ACTIVE',passwordHash:'hash',createdAt:new Date(),updatedAt:new Date(),...data};db.user.push(user);return user;
  };
  db.company.push({id:1,code:'test-company',name:'テスト会社',passwordHash:'legacy-hash'},{id:2,code:'other-company',name:'他社',passwordHash:'other-legacy'});
  const cookieFor = async user => {
    const id=randomUUID();db.authSession.push({id,userId:user.id,companyId:user.companyId,passwordFingerprint:fingerprint(user.passwordHash,secret),expiresAt:new Date(Date.now()+3600000)});
    return 'genba_session='+await sign({sub:user.id,jti:id,exp:Math.floor(Date.now()/1000)+3600},secret);
  };
  const request = (path,body,method='GET',cookie='',origin='http://localhost:5173') => options.app.request(path,{method,headers:{...(cookie?{Cookie:cookie}:{}),...(origin?{Origin:origin}:{}),'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {db,writes,locks,patch,addUser,cookieFor,request,matches};
}
