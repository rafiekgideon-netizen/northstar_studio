"""Regenerate the entirely synthetic fixtures. Run with Python 3 and PyMuPDF 1.26.6.
The encrypted file uses the documented synthetic password local-demo. No production data.
"""
from pathlib import Path
import json
import fitz

DEST = Path(__file__).resolve().parents[1] / 'fixtures' / 'statements'
DEST.mkdir(parents=True, exist_ok=True)
TRUTH = {}
STANDARD = [('2027-05-02','Salary',1820000),('2027-05-03','Checkers',-65000),('2027-05-04','Fuel',-32000)]
DEFAULT = {'Date':28, 'Description':162, 'Debit':370, 'Credit':482, 'Balance':594}
WIDTH, HEIGHT = 740, 520

def money(n):
    return f'{n/100:.2f}'

def write(page,x,y,text):
    page.insert_text((x,y),str(text),fontname='helv',fontsize=15)

def draw(doc,name,transactions,number=1,first=True,last=True,opening=1000000,header=True):
    page=doc.new_page(width=WIDTH,height=HEIGHT)
    ambiguous = name in ('ambiguous','no-year')
    swap = name == 'swapped'
    if header:
        write(page,28,40, 'SYNTHETIC STATEMENT')
        if not ambiguous:
            write(page,310,40,'May 2027')
        if name!='ambiguous':
            write(page,493,40,'ZAR' if name!='foreign' else 'USD')
        write(page,28,83,'Account ending 4242')
        write(page,595,83,'Page '+str(number))
    columns=DEFAULT
    if name=='unfamiliar':
        columns={'When':28,'Where':162,'Outbound':370,'Inbound':482,'After':594}
    if name=='signed':
        columns={'Booked':28,'Value date':144,'Details':244,'Ref':419,'Amount':497,'Balance':619}
    if name=='continuation' and number==2:
        columns={}
    for text,x in columns.items():
        write(page,x,130,text)
    xbalance = 619 if name=='signed' else 594
    if first and name!='no-totals':
        write(page,162,172,'Opening balance')
        write(page,xbalance,172,money(opening+int(name=='mismatch')))
    running=opening
    lines=[]
    for i,(date,title,n) in enumerate(transactions):
        running+=n
        lines.append((i,date,title,n,running))
    if name=='signed':
        lines.reverse()
    y=220
    for i,date,title,n,balance in lines:
        if name=='signed':
            write(page,28,y,date)
            write(page,144,y,'01 May')
            write(page,244,y,title)
            write(page,419,y,'TXA'+str(i))
            write(page,497,y,['18 200,00 CR','650,00 DR','(320,00)'][i])
        else:
            write(page,28,y, date[-2:]+' May' if ambiguous or name=='inferred' else date)
            if name=='wrapped' and i==1:
                write(page,162,y,'Checkers')
                write(page,162,y+21,'Groceries')
            else:
                write(page,162,y,title)
            write(page,482 if (n>0)!=swap else 370,y,money(abs(n)))
        if name!='no-totals':
            write(page,xbalance,y,money(balance))
        y+=56
    if last and name!='no-totals':
        write(page,162,y+5,'Closing balance')
        write(page,xbalance,y+5,money(running))
    if name=='printed':
        write(page,162,y+48,'Total credits')
        write(page,482,y+48,money(1820000))
        write(page,162,y+83,'Total debits')
        write(page,370,y+83,money(97000))
    if name=='unsafe':
        page.insert_link({'kind':fitz.LINK_URI,'uri':'https://example.invalid/forbidden','from':fitz.Rect(28,20,212,52)})
    return page

def raster(doc,name,transactions,**kwargs):
    art=fitz.open()
    page=draw(art,name,transactions,**kwargs)
    mixed_layer=name=='mixed-layer'
    clip=fitz.Rect(0,245 if mixed_layer else 0,WIDTH,HEIGHT)
    pix=page.get_pixmap(matrix=fitz.Matrix(2,2),clip=clip)
    sideways=name=='sideways'
    out=doc.new_page(width=HEIGHT if sideways else WIDTH,height=WIDTH if sideways else HEIGHT)
    if mixed_layer:
        top=fitz.Rect(0,0,WIDTH,245)
        out.show_pdf_page(top,art,0,clip=top)
    out.insert_image(out.rect if sideways else clip,stream=pix.tobytes('png'),rotate=90 if sideways else 0)
    if name=='rotated-scan':
        out.set_rotation(90)
    art.close()

def generate(name):
    doc=fitz.open()
    rows=STANDARD[:]
    status='balanced'
    options={}
    ocr=[]
    if name=='overlap':
        rows=STANDARD[1:]+[('2027-05-05','Bakery',-7520)]
    if name=='unsafe':
        rows=[('2027-05-03','<b>Review</b>',-800)]
    if name=='twins':
        rows=[('2027-05-03','Bakery',-7520)]*2
    if name=='fees':
        rows=[('2027-05-01','Bank fee',-4500), ('2027-05-01','Fee reversal',4500)]
    if name=='flag-dates':
        rows=[('2026-12-31','Bakery',-800), ('2027-05-10','Bakery',-3000)]
    if name=='missing-line':
        rows=[STANDARD[0],STANDARD[2]]
    if name in ('scan','rotated-scan','mixed-layer','sideways'):
        raster(doc,name,rows)
        ocr=[1]
    elif name in ('mixed','continuation'):
        draw(doc,name,rows[:1],last=False)
        if name=='mixed':
            ocr=[2]
        (raster if name=='mixed' else draw)(doc,name,rows[1:],number=2,first=False,opening=2820000)
    elif name=='duplicate-page':
        draw(doc,name,rows)
        draw(doc,name,rows,number=2)
    elif name=='long':
        rows=[]
        running=1000000
        for number in range(18):
            page=doc.new_page(width=WIDTH,height=HEIGHT+235)
            write(page,28,40,'SYNTHETIC STATEMENT    May 2027    ZAR    Page '+str(number+1))
            for text,x in DEFAULT.items():
                write(page,x,79,text)
            if not number:
                write(page,162,109,'Opening balance')
                write(page,594,109,money(running))
            for i in range(20):
                y=143+i*28
                title='Retail '+str(number*20+i+1)
                date='2027-05-0'+str(number//4+1)
                cents=-(number*100+i+1)
                running+=cents
                rows.append((date,title,cents))
                write(page,28,y,date)
                write(page,162,y,title)
                write(page,370,y,money(-cents))
                write(page,594,y,money(running))
            if number==17:
                write(page,162,712,'Closing balance')
                write(page,594,712,money(running))
    elif name=='too-many-pages':
        for _ in range(25):
            doc.new_page()
    elif name=='blank':
        doc.new_page()
        rows=[]
        ocr=[1]
        status='unavailable'
    elif name=='missing-line':
        page=draw(doc,name,STANDARD)
        page.add_redact_annot(fitz.Rect(0,236,WIDTH,290))
        page.apply_redactions()
    else:
        page=draw(doc,name,rows)
        if name=='rotated':
            page.set_rotation(90)
    if name=='password':
        options=dict(encryption=fitz.PDF_ENCRYPT_AES_256,user_pw='local-demo',owner_pw='synthetic-owner')
    if name=='restricted':
        options=dict(encryption=fitz.PDF_ENCRYPT_AES_256,user_pw='',owner_pw='synthetic-owner',permissions=fitz.PDF_PERM_PRINT)
    doc.save(DEST/(name+'.pdf'),deflate=True,garbage=3,no_new_id=True,**options)
    doc.close()
    if name=='restricted':
        TRUTH[name]={'error':'restricted'}
        return
    if name=='too-many-pages':
        TRUTH[name]={'error':'page-limit'}
        return
    if name in ('mismatch','missing-line'):
        status='mismatch'
    if name=='signed':
        rows.reverse()
    if name=='wrapped':
        rows[1]=('2027-05-03','Checkers Groceries',-65000)
    if name in ('ambiguous','no-year'):
        rows=[('',t,n) for d,t,n in rows]
    if name=='swapped':
        rows=[(d,m,-n) for d,m,n in rows]
        status='mismatch'
    if name=='no-totals':
        status='unavailable'
    expected={'rows':rows,'status':status,'ocr':ocr,'currency':None if name in ('ambiguous','blank') else 'USD' if name=='foreign' else 'ZAR'}
    if name=='unfamiliar':
        expected['map']={'date':0,'merchant':1,'debit':2,'credit':3,'balance':4,'amount':-1,'reference':-1}
    TRUTH[name]=expected

for case in ('digital','scan','mixed','mixed-layer','rotated','rotated-scan','sideways','wrapped','signed','password','continuation',
             'duplicate-page','overlap','twins','swapped','mismatch','missing-line','printed','ambiguous','no-year',
             'inferred','unfamiliar','fees','foreign','flag-dates','no-totals','unsafe','long','restricted','too-many-pages','blank'):
    generate(case)
(DEST/'broken.pdf').write_bytes(b'%PDF-1.7\n1 0 obj\n<< /Type /Page\n')
(DEST/'wrong.pdf').write_bytes(b'Synthetic non-PDF\n')
TRUTH['broken']={'error':'damaged'}
TRUTH['wrong']={'error':'signature'}
(DEST/'expected.json').write_text(json.dumps(TRUTH,indent=2)+'\n',encoding='utf-8')
