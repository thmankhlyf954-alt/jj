"""The figures as the shop's owner expects them.

Opens random shops, runs random sales, purchases, returns, cancellations, payments, counts, expenses and rate
changes in them, and after every step compares cash, debts, stock and profit with a model that knows nothing
of the ledger. A profit in a shop that never sold anything is a failure. Everything is rolled back.

  DB_URL=postgresql://... python3 scripts/owner_eye_probe.py <first seed> <shops> const|mixed
"""
import os
import psycopg2, random, json, sys, uuid, collections
seed0,n,mode=int(sys.argv[1]),int(sys.argv[2]),sys.argv[3]   # mode const|mixed
bad=0; done=collections.Counter(); steps=0
con=psycopg2.connect(os.environ['DB_URL']); cur=con.cursor()
def q(s,*a): cur.execute(s,a); return cur.fetchone()[0]
for seed in range(seed0,seed0+n):
    R=random.Random(seed); K=[0]
    def k(): K[0]+=1; return f'fz-{seed}-{K[0]:05d}'
    u=str(uuid.uuid4()); CU=R.choice(['SYP','USD'])
    cur.execute("insert into auth.users(id,email) values(%s,%s)",(u,u+'@f'))
    cur.execute("select set_config('request.jwt.claims',%s,true),set_config('request.jwt.claim.sub',%s,true)",(json.dumps({'sub':u,'role':'authenticated'}),u))
    o=q("select public.create_organization(%s,%s)",'F'+u[:6],CU); b=q("select id from branches where org_id=%s limit 1",o); x=q("select public.ensure_shop_cashbox(%s,%s,%s)",o,b,CU)
    today=q("select shop_today()")
    if CU=='SYP': q("select public.set_exchange_rate(%s,'USD','SYP','10000',%s,'manual')::text",o,today)
    P=[(q("select public.save_product(%s,null,%s,%s,null,'unit',%s,'9000',%s,true,null)",o,f'P{i}',f'P{i}',CU,str(c)),c) for i,c in enumerate((5000,800))]
    C=[q("select public.create_contact(%s,%s,'customer',%s,null,null,'0',null,null,null,null,%s,%s)",o,f'C{i}',CU,b,k()) for i in range(2)]
    V=[q("select public.create_contact(%s,%s,'supplier',%s,null,null,'0',null,null,null,null,%s,%s)",o,'V',CU,b,k())]
    cash=ar=ap=0; qty=[0,0]; goods=0; rev=0; exp=0; opening_credit=0; sales=[];purch=[];pays=[];log=[]
    lost=[0,0]; sold=[0,0]; ent=[0,0]; ent1=[0,0]; soldday=[0,0]; seen=[set(),set()]   # pieces missing, sold, entered today, sold today, prices paid
    b2=str(uuid.uuid4()); cur.execute("insert into branches(id,org_id,name) values(%s,%s,'B2')",(b2,o)); away=[0,0]
    def cost(i): return P[i][1] if mode=='const' else R.choice([P[i][1],P[i][1]*2,P[i][1]//2,P[i][1]*3])
    for st in range(R.randint(8,30)):
        op=R.choice(['open','count+','count-','slip','move','sale','sale','sale','sret','buy','buy','pret','pcan','pay','paycan','spay','exp','cash','edit','rate','found'])
        i=R.randrange(2); p,c0=P[i]; cur.execute('savepoint z')
        try:
            if op=='open':
                n_=R.randint(1,20); c=cost(i); q("select public.record_opening_stock(%s,%s,%s,%s,%s,%s,%s)::text",o,b,p,str(n_*1000),str(c),today,k())
                qty[i]+=n_; goods+=n_*c; ent[i]+=n_; seen[i].add(c)
            elif op=='count+':
                n_=R.randint(1,9); c=cost(i); q("select public.record_inventory_adjustment(%s,%s,%s,%s,%s,'c',%s,%s)::text",o,b,p,str(n_*1000),str(c),today,k())
                f_=min(n_,lost[i]); lost[i]-=f_; qty[i]+=n_; goods+=(n_-f_)*c; ent[i]+=n_-f_; seen[i].add(c)
            elif op in('count-','slip'):
                n_=R.randint(1,5)
                if n_>qty[i]-away[i]: continue
                q("select public.record_inventory_adjustment(%s,%s,%s,%s,null,'c',%s::date+%s,%s)::text",o,b,p,str(-n_*1000),today,0 if op=='slip' else 1,k()); qty[i]-=n_
                s_=min(n_,max(0,ent[i]-max(soldday[i],0))) if op=='slip' else min(n_,ent1[i]) # entered and lowered the same day
                if op=='slip': ent[i]-=s_
                else: ent1[i]-=s_
                goods-=s_*c0; lost[i]+=n_-s_
            elif op=='move':
                n_=R.randint(1,6); back=R.random()<.4
                if n_>(away[i] if back else qty[i]-away[i]): continue
                q("select public.transfer_inventory_between_branches(%s,%s,%s,%s,%s,%s,'mv',%s)::text",o,b2 if back else b,b if back else b2,p,str(n_*1000),today,k()); away[i]+=-n_ if back else n_
            elif op=='sale':
                n_=R.randint(1,6); pr=R.choice([9000,12000,4000,7777]); t=n_*pr; who=R.choice([None]+C); paid=t if who is None else R.choice([0,0,t//2,t])
                inv=q("select public.record_shop_trade(%s,%s,'sales',%s,%s,%s,%s,%s,%s)->>'invoice_id'",o,b,who,CU,json.dumps([{'product_id':p,'qty_milli':str(n_*1000),'unit_minor':str(pr)}]),str(paid),x if paid else None,k())
                qty[i]-=n_; sold[i]+=n_; soldday[i]+=n_; cash+=paid; ar+=t-paid; rev+=t; sales.append([inv,i,n_,pr,who,today])
            elif op=='sret' and sales:
                s=R.choice(sales); 
                if s[2]<1: continue
                n_=R.randint(1,s[2]); t=n_*s[3]; ln=q("select id from invoice_lines where invoice_id=%s",s[0])
                room=q("select coalesce(sum(room),0)::bigint from public.invoice_debt_items(%s,%s)",o,s[0]) if s[4] else 0
                ref=t-min(t,room)
                q("select public.record_sales_return(%s,%s,%s,%s,%s,%s,%s)::text",o,s[0],json.dumps([{'invoice_line_id':ln,'qty_milli':str(n_*1000)}]),str(ref),x if ref else None,k(),today)
                s[2]-=n_; qty[s[1]]+=n_; sold[s[1]]-=n_; soldday[s[1]]-=n_; cash-=ref; ar-=t-ref; rev-=t
            elif op=='buy':
                n_=R.randint(1,12); c=cost(i); t=n_*c; paid=R.choice([0,0,t,t//2]); 
                inv=q("select public.record_shop_trade(%s,%s,'purchase',%s,%s,%s,%s,%s,%s)->>'invoice_id'",o,b,V[0],CU,json.dumps([{'product_id':p,'qty_milli':str(n_*1000),'unit_minor':str(c)}]),str(paid),x if paid else None,k())
                seen[i].add(c); qty[i]+=n_; cash-=paid; ap+=t-paid; goods+=t; purch.append([inv,i,n_,c,n_,paid,True])
            elif op in('pret','pcan') and purch:
                s=R.choice(purch)
                if not s[6]: continue
                if op=='pcan':
                    q("select public.cancel_purchase(%s,%s,%s,%s)::text",o,s[0],k(),today); s[6]=False; t=s[4]*s[3]; qty[s[1]]-=s[4]; goods-=t
                    ap=None
                else:
                    if s[2]<1: continue
                    n_=R.randint(1,s[2]); t=n_*s[3]; ln=q("select id from invoice_lines where invoice_id=%s",s[0]); room=q("select coalesce(sum(room),0)::bigint from public.invoice_debt_items(%s,%s)",o,s[0]); ref=t-min(t,room)
                    q("select public.record_purchase_return(%s,%s,%s,%s,%s,%s,%s)::text",o,s[0],json.dumps([{'invoice_line_id':ln,'qty_milli':str(n_*1000)}]),str(ref),x if ref else None,k(),today)
                    s[2]-=n_; qty[s[1]]-=n_; cash+=ref; ap-=t-ref; goods-=t
                if ap is None:
                    # cash paid with the purchase comes back; what is owed falls by the rest
                    cash+=s[5]; ap=apsave-(t-s[5])
            elif op=='pay':
                who=R.choice(C); bal=q("select coalesce(sum(amount_minor*direction),0)::bigint from contact_transactions where contact_id=%s",who)
                if bal<=0: continue
                a=R.randint(1,bal); t=q("select public.post_contact_payment(%s,'receivable',%s,%s,%s,%s,%s,%s)::text",who,b,x,CU,str(a),today,k()); cash+=a; ar-=a; pays.append((a,))
            elif op=='paycan':
                cur.execute("select t.id,t.amount_minor,t.account_side from contact_transactions t where t.org_id=%s and source_type='payment' and not exists(select 1 from operation_cancellations z where z.source_id=t.id) order by t.created_at,t.id",(o,)); rs=cur.fetchall()
                if not rs: continue
                r=R.choice(rs); q("select public.cancel_contact_payment(%s,%s,%s,%s)::text",o,r[0],k(),today)
                if r[2]=='receivable': cash-=r[1]; ar+=r[1]
                else: cash+=r[1]; ap+=r[1]
            elif op=='spay':
                bal=q("select coalesce(sum(amount_minor*direction),0)::bigint from contact_transactions where contact_id=%s",V[0])
                if bal<=0: continue
                a=R.randint(1,bal); q("select public.post_contact_payment(%s,'payable',%s,%s,%s,%s,%s,%s)::text",V[0],b,x,CU,str(a),today,k()); cash-=a; ap-=a
            elif op=='found':
                if not lost[i]: continue
                n_=lost[i]+R.randint(0,3); c=cost(i); q("select public.record_inventory_adjustment(%s,%s,%s,%s,%s,'c',%s::date+1,%s)::text",o,b,p,str(n_*1000),str(c),today,k())
                goods+=(n_-lost[i])*c; ent1[i]+=n_-lost[i]; lost[i]=0; qty[i]+=n_; seen[i].add(c)
            elif op=='exp':
                a=R.randint(1,9000); q("select public.post_smart_expense(%s,%s,%s,%s,%s,'rent',%s)::text",o,b,today,CU,str(a),k()); cash-=a; exp+=a
            elif op=='cash':
                a=R.randint(max(cash,0),max(cash,0)+500000); q("select public.record_cash_count(%s,%s,%s,%s,null,true)::text",o,x,str(a),k()); cash=a
            elif op=='edit':
                q("select public.save_product(%s,%s,%s,%s,null,'unit',%s,%s,%s,true,null)::text",o,p,f'P{i}',f'P{i}',CU,str(R.choice([9000,11000])),str(R.choice([c0,c0+300])))
            elif op=='rate':
                if CU=='USD': continue
                q("select public.set_exchange_rate(%s,'USD','SYP',%s,%s,'manual')::text",o,str(R.randint(8000,15000)),today)
            else: continue
            cur.execute('set constraints all immediate'); cur.execute('set constraints all deferred')
        except psycopg2.Error as e:
            if ap is None: ap=apsave
            cur.execute('rollback to savepoint z'); done['refused '+op+': '+str(e).split('\n')[0][:60]]+=1; continue
        finally: apsave=ap
        done[op]+=1; steps+=1; log.append(op)
        j=q("select public.get_shop_boxes(%s,%s)",o,CU); g=[int(j[f]) for f in('cash_minor','receivable_minor','payable_minor','stock_minor','profit_minor','expenses_minor','other_minor')]
        layer=q("select coalesce(round(sum(qty_milli::numeric*unit_cost_minor)/1000),0)::bigint from stock_movements where org_id=%s",o); Q=[q("select coalesce(sum(qty_milli),0)::bigint/1000 from stock_movements where product_id=%s",P[z][0]) for z in(0,1)]
        cb=q("select coalesce(sum(case when account_side='receivable' then amount_minor*direction else 0 end),0)::text||'/'||coalesce(sum(case when account_side='payable' then amount_minor*direction else 0 end),0) from contact_transactions where org_id=%s",o)
        err=[]
        if g[0]!=cash: err.append(('cash',g[0],cash))
        if g[1]!=ar or cb.split('/')[0]!=str(ar): err.append(('ar',g[1],ar,cb))
        if g[2]!=ap or cb.split('/')[1]!=str(ap): err.append(('ap',g[2],ap,cb))
        if g[3]!=layer: err.append(('stock/layers',g[3],layer))
        if Q!=qty: err.append(('qty',Q,qty))
        if g[5]!=exp or g[6]: err.append(('exp/other',g[5],exp,g[6]))
        if mode=='const':
            sv=sum(qty[z]*P[z][1] for z in(0,1))
            if g[3]!=sv: err.append(('stock value',g[3],sv))
            want=rev-(goods-sv)
            if g[4]!=want: err.append(('profit',g[4],want))
        else:
            # the cost of the pieces sold and missing, at some price they were really bought at
            N=[sold[z]+lost[z] for z in(0,1)]
            if not (rev-sum(N[z]*max(seen[z],default=0) for z in(0,1))-40<=g[4]<=rev-sum(N[z]*min(seen[z],default=0) for z in(0,1))+40): err.append(('profit out of reach',g[4],rev,N,[sorted(a) for a in seen]))
            if N==[0,0] and g[4]!=rev: err.append(('nothing sold or missing, yet a profit or a loss',g[4],rev))
        led=q("select coalesce(sum(debit-credit),0)::bigint from journal_lines l join org_settings s on s.org_id=l.org_id and l.account_id=s.cogs_account_id where l.org_id=%s and l.currency=%s",o,CU)
        its=q("select coalesce(round(sum(z.cogs)),0)::bigint from unnest(%s::uuid[]) x, public.item_cost_position(%s,x,%s) z",[a[0] for a in P],o,CU)
        if abs(led-its)>3: err.append(('cost per item',led,its))
        if int(j['pending_profit_minor'])+int(j['collected_profit_minor'])!=g[4]: err.append(('pending+collected',j))
        if not sales and g[4]>0: err.append(('PROFIT WITHOUT SALE',g[4]))
        if err: bad+=1; print('SEED',seed,CU,log[-8:],err); break
    con.rollback()
print(mode,'shops',n,'steps',steps,'bad',bad); print(dict(done))
sys.exit(1 if bad else 0)
