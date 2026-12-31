"""Figures use the same participants within a panel. No raw records are exported."""
from pathlib import Path
import sys
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from score import out,save,contrast
from select_guard import load,choose,frozen,cfg
from metrics import locate,mask
work=Path(sys.argv[1])
rule=frozen()
plt.rcParams.update({'axes.spines.top':False,'axes.spines.right':False,'axes.titleweight':'bold',
                     'axes.titlelocation':'left','font.size':10,'axes.edgecolor':'#a7b0be','text.color':'#182b42'})
colors=['#44546d','#d17c24','#9172b8','#3575bb','#ae4256','#008b77','#578ca7','#6551ae','#d15517']
labels=dict(zip(['G0','G1','G2','G3','G4','G5','B','G6','G7'],['Input','Regression','ICA','Mix-T','Mix-F','Oracle F','Predicted F','Smart F','New guard']))
palette=dict(zip(labels,colors))
def chart(name,title,note):
    fig=plt.gcf()
    fig.suptitle(title,x=.035,y=.98,ha='left',fontsize=15,fontweight='bold')
    fig.text(.035,.025,note,fontsize=9,color='#45536c')
    fig.tight_layout(rect=(.015,.07,.985,.95))
    fig.savefig(out/(name+'.png'),dpi=150)
    plt.close(fig)
def read(file):
    return pd.read_csv(out/(file+'.csv'),dtype={'subject':str})
def label(ax,values,labs):
    ax.set_xticks(range(len(values)),labs)
    for i,v in enumerate(values):ax.text(i,v+.02,f'{v:.0%}',ha='center')
    ax.set_ylim(0,1.13)

b=read('blocks');q=read('matched');e=read('events')
s=read('sweep');chain=read('chain');loc=read('location')
stat=[];summary=[];flow=[];results=[]
for sid in map(str,cfg['test']):
    for source in ['detector','resolved','G6','G7']:
        if source in ('G6','G7'):
            rec=[]
            for path in sorted(work.glob(f'paired_{sid}_*.json')):
                m,w=load(path)
                z=w['G6'] if source=='G6' else choose(m,w,rule)[0]
                rec.append(locate(mask(len(z),m['mask']),z!=w['G0'],500,cfg['eventIoU']))
            t=pd.DataFrame(rec)
        else:
            t=loc.query("dataset=='paired' and subject==@sid and mask==@source")
        tp,fp,fn=t[['tp','fp','fn']].sum()
        row=dict(subject=sid,source=source,tp=tp,fp=fp,fn=fn,
                 precision=tp/(tp+fp) if tp+fp else np.nan,recall=tp/3,f1=2*tp/(2*tp+fp+fn),
                 iou=t.intersection.sum()/t.union.sum(),outside=t.outside.mean(),
                 startMs=t.onsetSumMs.sum()/tp if tp else np.nan,endMs=t.endSumMs.sum()/tp if tp else np.nan)
        summary.append(row)
    for d in ('paired','real'):
        f=e.query('dataset==@d and subject==@sid')
        for method in ['G6','C21','G7']:
            selected=f[method]>0
            flow.append(dict(dataset=d,subject=sid,method=method,resolved=len(f),selected=selected.sum(),
                             screened=f.baseline.isin(['apply','rollback']).sum(),
                             validProxies=f.valid.sum(),passingDoses=f.passed.sum(),
                             newlySelected=(selected&(f.G6==0)).sum(),
                             newWithLowerError=(selected&(f.G6==0)&(f.after<f.before)).sum() if method=='G7' and d=='paired' else np.nan))
det=save('detection',summary);save('funnel',flow)
for source,part in det.groupby('source'):
    for key in ['precision','recall','f1','iou','outside','startMs','endMs']:
        contrast(stat,'paired','detection',source,'zero',key,part[key])
for d in ['paired','sleep','real','identity','video']:
    for (m,c),part in b[b.dataset==d].groupby(['method','condition']):
        for key in ['R','D','orthogonal','changed','falseEdit','absR','peak']:
            contrast(stat,d,c,m,'zero',key,part.groupby('subject')[key].mean())
for a,b2 in [('B','A'),('C','B'),('D','C')]:
    for dose,part in chain[chain.dataset=='paired'].groupby('dose'):
        for k in ['R','outside','orthogonal','inside','D']:
            wide=part.pivot_table(index='subject',columns='method',values=k)
            contrast(stat,'paired',dose,a,b2,k,wide[a]-wide[b2])
for d in ('paired','real'):
    for condition,part in b[b.dataset==d].groupby('condition'):
        for k in ['changed','falseEdit']:
            if k=='falseEdit' and d=='real': continue
            for method in ('G6','G7'):
                changed=part[part.method==method].groupby('subject')[k].apply(lambda v:(v>0).mean())
                contrast(stat,d,condition,method,'zero','block_'+k,changed)
save('intervals',stat)

fig,ax=plt.subplots(figsize=(10,4.2))
ax.axis('off')
for y,col,t in [(.89,colors[0],'Same 8 s input  →  frozen Mix-F residual  ×  21 doses'),
                (.6,colors[5],'A    Known injection mask      │      Location ceiling'),
                (.4,colors[6],'B    Predicted event mask      │      No guard'),
                (.2,colors[7],'C    Same predicted mask      │      Baseline checks'),
                (0,colors[8],'D    Same predicted mask      │      Experimental checks')]:
    ax.text(.5,y,t,ha='center',va='center',color='white',weight='bold',fontsize=12,
            bbox={'boxstyle':'round,pad=.55','fc':col,'ec':'none'},transform=ax.transAxes)
chart('design','NC-Mix-Ablation-1    /    Controlled contrasts','A–B isolates mask choice. B–C and C–D compare fixed-dose event checks. G6 also runs the unchanged production policy.')

fig,axs=plt.subplots(1,2,figsize=(10,4))
for ax,group,title in zip(axs,[['detector','resolved'],['G6','G7']],['Detection','Actual edit support']):
    for i,src in enumerate(group):
        sub=det[det.source==src]
        t,p,n=sub[['tp','fp','fn']].sum()
        ax.bar(np.arange(4)+i*.37,[t/(t+p),t/(t+n),2*t/(2*t+p+n),sub.iou.mean()],.35,label=src,color=colors[i+3])
    ax.set_xticks(np.arange(4)+.18,['Precision','Recall','F1','Mask IoU'])
    ax.set_ylim(0,.4); ax.legend(frameon=False);ax.set_title(title)
chart('detection','Known injection support    /    30 events, 10 controls','Pooled event counts at IoU ≥ 0.25. Mask IoU averaged by participant. Native blinks may also be present in the background.')

tr=read('trials').query("dataset=='paired' and alpha>0")
fig,ax=plt.subplots(figsize=(9,4.6))
counts=pd.concat([tr[k].dropna().str.split('|').explode().value_counts() for k in ['oldFailures','newFailures']],axis=1).fillna(0)
counts.columns=['C   Baseline','D   Experimental']
counts.loc[counts.max(axis=1).nlargest(9).index[::-1]].plot.barh(ax=ax,color=colors[7:],width=.78)
ax.legend(frameon=False);ax.set_xlabel('Rejected event × dose checks');ax.set_ylabel('')
chart('rejections','Why candidates were withheld',f'{len(tr)} nonzero doses across {len(tr)//20} resolved events, including controls. Multiple reasons can apply to one dose.')

fig,axs=plt.subplots(2,1,figsize=(10,5),sharex=True)
# Public CC0 group means, never export individual EEG.
pooled={}
for sid in cfg['test']:
    meta,w=load(work/f'paired_{sid}_00.json')
    w['G7']=choose(meta,w,rule)[0]
    for k in ['G0','G5','B','G6','G7']:
        pooled.setdefault(k,[]).append(w[k]-w['target'])
for ax,keys in zip(axs,[['G0','G5','B'],['G0','G6','G7']]):
    for k in keys:
        v=np.mean(pooled[k],axis=0)
        ax.plot(np.arange(len(v))/500,v,label=labels[k],color=palette[k],lw=1.6,ls='--' if k=='G7' else '-')
    ax.set_xlim(2.8,4.8);ax.set_ylabel('Mean error (µV)');ax.legend(frameon=False,ncol=3,loc='upper right')
axs[1].set_xlabel('Time in block (s)')
chart('waves','Before and after    /    Output minus pre-injection EEG','PURSUE, −5 dB. Signed group mean across 10 participants, aligned at 3.3 s. Opposite polarities can cancel.')

fig,axs=plt.subplots(1,2,figsize=(11,5.2))
for ax,d in zip(axs,['paired','sleep']):
    methods=list(labels)[1:] if d=='paired' else list(labels)[1:6]
    part=s[s.dataset==d]
    counts=part.groupby(['subject','method']).size().unstack().reindex(columns=methods)
    ids=counts.index[(counts==len(cfg['alpha'])*(3 if d=='paired' else 10)).all(axis=1)]
    assert len(ids), 'No common participants'
    part=part[part.subject.isin(ids)]
    pts=[]
    for key in methods:
        group=part[part.method==key].groupby('alpha')[['R','orthogonal']].mean()
        xy=list(zip(100*group.R,group.orthogonal))
        pts.extend(xy)
        ax.plot(*zip(*xy),'.-',ms=4,lw=1.5,color=palette[key],label=labels[key])
    best=np.inf
    for x,y in sorted(pts):
        if y<best:
            ax.scatter(x,y,s=11,facecolor='#17283d',zorder=7)
            best=y
    for t in cfg['target']:ax.axvline(t*100,ls=':',color='#8592a4',lw=.8)
    ax.set_title(('PURSUE' if d=='paired' else 'Sleep-EDF')+f'   ·   common n = {len(ids)}')
    ax.set_xlabel('Absolute projection residual (%)');ax.set_ylabel('Orthogonal RMS error (µV)')
    ax.legend(frameon=False,fontsize=8,ncol=2)
    ax.set_xlim(left=0);ax.set_ylim(bottom=-.3)
chart('pareto','Residual versus distortion    /    complete participants only','Black dots are nondominated measured points. Dashed lines mark targets. Curves scale final corrections, without extrapolation.')

part=q.query("dataset=='sleep' and target==0.5 and status=='matched' and method in ['G3','G4','G5']")
fig,axs=plt.subplots(1,2,figsize=(9,4.4))
for ax,k,title in zip(axs,['slow','spindle'],['Slow waves','Spindles']):
    z=part.groupby('method').sum(numeric_only=True)
    rates=z[k+'Matched']/z[k+'N']
    ax.bar(range(3),rates,color=colors[3:6],width=.62)
    label(ax,rates,[labels[m] for m in z.index])
    ax.set_title(title+f"   ·   {int(z[k+'N'].iloc[0])} baseline candidates")
chart('sleep','Sleep-EDF    /    matched at 50% residual','One-to-one overlap with input candidates, IoU ≥ 0.5. All 10 participants. Native 100 Hz excludes smart cleaning.')

# Preserve the full test cohort for the main localization contrast, even when
# ICA or the regression reference was unavailable for a conventional arm.
fig,(ax,zoom)=plt.subplots(1,2,figsize=(10,4.8))
part=s[s.dataset=='paired']
for method in ['G5','B','G6','G7']:
    pt=part[part.method==method].groupby('alpha')[['R','orthogonal']].mean()
    for axis in (ax,zoom):
        axis.plot(100*pt.R,pt.orthogonal,'.-',label=labels[method],color=palette[method])
for axis,title in [(ax,'All 10 test participants'),(zoom,'Near unchanged input')]:
    axis.set_title(title)
    axis.set_xlabel('Absolute projection residual (%)')
    axis.set_ylabel('Orthogonal RMS error (µV)')
    axis.grid(alpha=.15)
ax.legend(frameon=False)
zoom.set(xlim=(95,100.5),ylim=(-.05,2))
chart('selective','Selective methods    /    common cohort','Each point scales a final edit. The new guard changed the background but never touched an injected sample.')
