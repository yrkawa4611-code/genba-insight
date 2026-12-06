import assert from 'node:assert/strict';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import { sign } from 'hono/jwt';
import { memoryDatabase } from './helpers/memory-db.mts';
import { loginSchema, fingerprint, accountAttemptKeys } from '../apps/api/src/security.ts';
process.env.DATABASE_URL='postgresql://test:test@localhost:5432/test';
process.env.JWT_SECRET='individual-test-secret';
const {app,prisma}=await import('../apps/api/src/index.ts');
const password='testPassword123!';
const passwordHash=await bcrypt.hash(password,4);
function setup(t){const f=memoryDatabase(t,prisma,{app});f.admin=f.addUser({loginId:'admin',displayName:'管理者',passwordHash});f.member=f.addUser({loginId:'member',displayName:'一般社員',role:'MEMBER',passwordHash});f.other=f.addUser({companyId:2,loginId:'admin',displayName:'他社管理者',passwordHash});f.login=(loginId='admin',pwd=password,companyCode='test-company')=>f.request('/auth/login',{companyCode,loginId,password:pwd},'POST');return f;}
const project={id:1,companyId:1,name:'テスト現場',address:'東京都',structure:'木造',areaTsubo:30,contractPrice:3300000,startDate:new Date('2026-10-01'),plannedEndDate:new Date('2026-10-10'),originalPlannedEndDate:new Date('2026-10-10'),completedDate:null,profitFinalizedAt:null,taxBasisConfirmed:true,laborUnitPrice:20000,targetProfitMargin:null,hasAdditionalWork:null};
const input={...project,startDate:'2026-10-01',plannedEndDate:'2026-10-10',completedDate:null};
const cookie=response=>response.headers.get('Set-Cookie').split(';')[0];
const token=url=>new URLSearchParams(new URL(url).hash.slice(1)).get('token');

test('individual login needs company and personal ID; legacy shared login never works',async t=>{
 const f=setup(t);f.db.company[0].passwordHash=passwordHash;
 assert.equal((await f.request('/auth/login',{companyCode:'test-company',password},'POST')).status,400);
 assert.equal((await f.login('unknown')).status,401);
 const response=await f.login();assert.equal(response.status,200);const data=await response.json();
 assert.equal(data.user.id,f.admin.id);assert.equal(data.user.role,'ADMIN');assert.equal(data.token,undefined);assert.equal(data.user.passwordHash,undefined);
 assert.match(response.headers.get('Set-Cookie'),/HttpOnly/);assert.match(response.headers.get('Set-Cookie'),/SameSite=Lax/);
 const me=await f.request('/auth/me',undefined,'GET',cookie(response));assert.equal(me.status,200);assert.equal((await me.json()).user.loginId,'admin');
});

test('retirement disables new logins, copied sessions and all reads/writes while retaining history',async t=>{
 const f=setup(t);f.db.project.push({...project});const admin=await f.cookieFor(f.admin),member=await f.cookieFor(f.member),other=await f.cookieFor(f.other);
 assert.equal((await f.request('/users/'+f.member.id,{status:'DISABLED',actorUserId:f.other.id},'PUT',admin)).status,200);
 assert.equal((await f.login('member')).status,401);
 for(const [path,method,body]of [['/projects','GET'],['/calendar','GET'],['/projects/1','PUT',input],['/auth/me','GET']]) assert.equal((await f.request(path,body,method,member)).status,401,path);
 assert.equal((await f.request('/auth/me',undefined,'GET',other)).status,200);
 const history=f.db.auditLog.find(row=>row.action==='DISABLE');assert.equal(history.actorUserId,f.admin.id);assert.equal(history.entityId,f.member.id);
 assert.ok(f.db.user.some(u=>u.id===f.member.id));
});

test('members cannot administer, view history, delete or finalize; company IDs cannot be forged',async t=>{
 const f=setup(t);f.db.project.push({...project},{...project,id:2,companyId:2});const member=await f.cookieFor(f.member),admin=await f.cookieFor(f.admin);
 for(const [path,method,body]of [['/users','GET'],['/audit-logs','GET'],['/users/'+f.admin.id,'PUT',{role:'MEMBER'}],['/projects/1','DELETE'],['/calendar/1','DELETE'],['/projects/1/finalize','POST'],['/projects/1/reopen','POST']]) assert.equal((await f.request(path,body,method,member)).status,403,path);
 assert.equal((await f.request('/projects/1',{...input,address:'一般社員が更新',actorName:'偽名'},'PUT',member)).status,200);
 assert.equal(f.db.auditLog.at(-1).actorUserId,f.member.id);
 assert.equal(f.db.auditLog.at(-1).actorName,'一般社員');
 assert.equal((await f.request('/users/'+f.other.id,{status:'DISABLED'},'PUT',admin)).status,404);
 assert.equal((await f.request('/projects/2',input,'PUT',admin)).status,404);
 assert.equal((await f.request('/users',{loginId:'new-user',displayName:'新人',role:'MEMBER',companyId:2},'POST',admin)).status,201);
 assert.equal(f.db.user.at(-1).companyId,1);
});

test('self removal is blocked and simultaneous admin demotions leave an administrator',async t=>{
 const f=setup(t);const second=f.addUser({loginId:'second-admin',passwordHash});const a=await f.cookieFor(f.admin),b=await f.cookieFor(second);
 assert.equal((await f.request('/users/'+f.admin.id,{status:'DISABLED'},'PUT',a)).status,409);
 assert.equal((await f.request('/users/'+f.admin.id,{role:'MEMBER'},'PUT',a)).status,409);
 const responses=await Promise.all([f.request('/users/'+second.id,{role:'MEMBER'},'PUT',a),f.request('/users/'+f.admin.id,{role:'MEMBER'},'PUT',b)]);
 assert.equal(responses.filter(r=>r.status===200).length,1);
 assert.equal(f.db.user.filter(u=>u.companyId===1&&u.status==='ACTIVE'&&u.role==='ADMIN').length,1);
});

test('stopped users are checked again inside the business transaction',async t=>{
 const f=setup(t);f.db.project.push({...project});const member=await f.cookieFor(f.member);const transaction=prisma.$transaction;
 f.patch(prisma,'$transaction',(work,options)=>{f.member.status='DISABLED';return transaction(work,options)});
 assert.equal((await f.request('/projects/1',{...input,address:'禁止された更新'},'PUT',member)).status,401);
 assert.equal(f.db.project[0].address,'東京都');assert.equal(f.db.auditLog.length,0);
});

test('invite is single use, password is chosen by the person and credentials never enter history',async t=>{
 const f=setup(t);const admin=await f.cookieFor(f.admin);
 const invited=await f.request('/users',{loginId:'new-user',displayName:'新人',role:'MEMBER'},'POST',admin);assert.equal(invited.status,201);const invitation=await invited.json();
 assert.equal(invitation.user.passwordHash,undefined);const activationToken=token(invitation.activationUrl);assert.equal(activationToken.length,43);
 assert.ok(!JSON.stringify(f.db.userActivation).includes(activationToken));
 assert.equal((await f.login('new-user')).status,401);
 assert.equal((await f.request('/auth/activate',{token:activationToken,password:'newPassword123!'},'POST')).status,200);
 assert.equal((await f.request('/auth/activate',{token:activationToken,password:'newPassword123!'},'POST')).status,400);
 assert.equal((await f.login('new-user','newPassword123!')).status,200);
 const history=JSON.stringify(f.db.auditLog);for(const secret of [activationToken,'newPassword123!',passwordHash,'passwordHash'])assert.ok(!history.includes(secret));
});

test('reissuing invalidates the old link, expiry and stopping a pending person prevent activation',async t=>{
 const f=setup(t),admin=await f.cookieFor(f.admin);
 const invited=await (await f.request('/users',{loginId:'new-user',displayName:'新人',role:'MEMBER'},'POST',admin)).json();
 const reissued=await (await f.request('/users/'+invited.user.id+'/activation',undefined,'POST',admin)).json();
 assert.equal((await f.request('/auth/activate',{token:token(invited.activationUrl),password},'POST')).status,400);
 f.db.userActivation[0].expiresAt=new Date(Date.now()-1);
 assert.equal((await f.request('/auth/activate',{token:token(reissued.activationUrl),password},'POST')).status,400);
 const latest=await (await f.request('/users/'+invited.user.id+'/activation',undefined,'POST',admin)).json();
 assert.equal((await f.request('/users/'+invited.user.id,{status:'DISABLED'},'PUT',admin)).status,200);
 assert.equal((await f.request('/auth/activate',{token:token(latest.activationUrl),password},'POST')).status,400);
 assert.equal((await f.request('/users',{loginId:'new-user',displayName:'別人',role:'MEMBER'},'POST',admin)).status,409);
});

test('reset revokes only the target person and self password change is personal',async t=>{
 const f=setup(t),admin=await f.cookieFor(f.admin),member=await f.cookieFor(f.member);
 const reset=await f.request('/users/'+f.member.id+'/activation',undefined,'POST',admin);assert.equal(reset.status,200);
 assert.equal((await f.request('/auth/me',undefined,'GET',member)).status,401);assert.equal((await f.request('/auth/me',undefined,'GET',admin)).status,200);
 const resetData=await reset.json();assert.equal((await f.request('/auth/activate',{token:token(resetData.activationUrl),password:'recoveredPassword123!'},'POST')).status,200);
 assert.equal((await f.login('member')).status,401);const newMember=cookie(await f.login('member','recoveredPassword123!'));
 assert.equal((await f.request('/auth/password',{currentPassword:password,newPassword:'newAdminPassword123!'},'PUT',admin)).status,204);
 assert.equal((await f.request('/auth/me',undefined,'GET',admin)).status,401);assert.equal((await f.request('/auth/me',undefined,'GET',newMember)).status,200);
 assert.equal((await f.login('admin','newAdminPassword123!')).status,200);
});

test('audit failure rolls back data and project delete preserves child deletion/unlink history',async t=>{
 const f=setup(t);f.db.project.push({...project});const admin=await f.cookieFor(f.admin);
 const audit=prisma.auditLog.create;f.patch(prisma.auditLog,'create',async()=>{throw new Error('fixture audit failure')});
 assert.equal((await f.request('/projects/1',{...input,address:'失敗した更新'},'PUT',admin)).status,500);assert.equal(f.db.project[0].address,'東京都');assert.equal(f.db.auditLog.length,0);
 f.patch(prisma.auditLog,'create',audit);
 f.db.costEntry.push({id:5,projectId:1,category:'MISC',detail:null,amount:1000,occurredAt:new Date(),memo:null});
 f.db.calendarEntry.push({id:10,companyId:1,projectId:1,title:'予定',recorderName:'記入者',startDate:new Date('2026-10-01'),plannedEndDate:new Date('2026-10-10'),memo:null});
 assert.equal((await f.request('/projects/1',undefined,'DELETE',admin)).status,204);
 assert.equal(f.db.project.length,0);assert.equal(f.db.costEntry.length,0);assert.equal(f.db.calendarEntry[0].projectId,null);
 assert.deepEqual(f.db.auditLog.map(log=>[log.entityType,log.action]),[['project','DELETE'],['costEntry','DELETE'],['calendarEntry','UPDATE']]);
 assert.ok(f.db.auditLog.every(log=>log.projectId===1&&log.actorUserId===f.admin.id));
});

test('audit history is company-scoped, filtered and paginated with no update/delete route',async t=>{
 const f=setup(t),admin=await f.cookieFor(f.admin);
 for(let i=0;i<52;i++)f.db.auditLog.push({id:'audit-'+String(i).padStart(3,'0'),companyId:1,actorUserId:f.admin.id,actorName:'管理者',entityType:'project',entityId:'1',action:'UPDATE',changes:[],createdAt:new Date(1000+i)});
 f.db.auditLog.push({id:'foreign',companyId:2,createdAt:new Date(999999),entityType:'project'});
 const first=await (await f.request('/audit-logs?companyId=2',undefined,'GET',admin)).json();assert.equal(first.entries.length,50);assert.ok(first.entries.every(log=>log.companyId===1));
 const next=await (await f.request('/audit-logs?cursor='+first.nextCursor,undefined,'GET',admin)).json();assert.equal(next.entries.length,2);assert.equal(next.nextCursor,null);
 assert.equal((await f.request('/audit-logs?cursor=foreign',undefined,'GET',admin)).status,400);
 assert.equal((await f.request('/audit-logs',{},'DELETE',admin)).status,404);
});

test('legacy sessions and foreign-company sessions cannot authenticate an individual',async t=>{
 const f=setup(t);const oldId='legacy';f.db.authSession.push({id:oldId,companyId:1,passwordFingerprint:fingerprint(passwordHash,process.env.JWT_SECRET),expiresAt:new Date(Date.now()+100000)});
 const old=await sign({sub:'1',jti:oldId,exp:Math.floor(Date.now()/1000)+1000},process.env.JWT_SECRET);
 assert.equal((await f.request('/auth/me',undefined,'GET','genba_session='+old)).status,401);
 const own=await f.cookieFor(f.admin);f.db.authSession.at(-1).companyId=2;assert.equal((await f.request('/auth/me',undefined,'GET',own)).status,401);
 assert.equal(loginSchema.safeParse({companyCode:'test-company',loginId:'社員',password}).success,false);
});

test('revoked sessions cannot finish writes or password changes after middleware authentication',async t=>{
 const f=setup(t);f.db.project.push({...project});const member=await f.cookieFor(f.member);const transaction=prisma.$transaction;
 f.patch(prisma,'$transaction',(work,options)=>{f.db.authSession=[];return transaction(work,options)});
 assert.equal((await f.request('/projects/1',{...input,address:'revoked'},'PUT',member)).status,401);
 assert.equal(f.db.project[0].address,'東京都');
 const admin=await f.cookieFor(f.admin);
 assert.equal((await f.request('/auth/password',{currentPassword:password,newPassword:'replacementPassword123!'},'PUT',admin)).status,401);
 assert.equal(f.db.user.find(u=>u.id===f.admin.id).passwordHash,passwordHash);
});

test('a login racing with retirement cannot issue a reusable session',async t=>{
 const f=setup(t),transaction=prisma.$transaction;
 f.patch(prisma,'$transaction',(work,options)=>{f.member.status='DISABLED';return transaction(work,options)});
 assert.equal((await f.login('member')).status,401);assert.equal(f.db.authSession.length,0);
});
