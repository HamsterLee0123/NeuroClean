"""Per-participant, post-hoc attenuation paths and actual paired support."""
import csv,sys
from pathlib import Path
from matplotlib import pyplot as plt
from matplotlib.lines import Line2D

root=Path(sys.argv[1])
curves=list(csv.DictReader((root/'curves.csv').open()))
rows=list(csv.DictReader((root/'subjects.csv').open()))
colors=['#16669e','#ad3e21','#0a8069']
fig,ax=plt.subplots(2,2,figsize=(11,7.6))
fig.subplots_adjust(left=.09,right=.96,bottom=.115,top=.83,hspace=.54,wspace=.26)
fig.suptitle('NC-Aware-1    |    Matched ocular residual',x=.08,y=.98,ha='left',weight='bold',fontsize=18)
fig.legend([Line2D([],[],color=c,lw=3) for c in colors],['A   Mix-F','B   Profile guard','C   Masked OLS'],loc='upper left',bbox_to_anchor=(.07,.934),ncol=3,frameon=False)
for i,(study,title) in enumerate([('erp','ERP CORE   /   P3'),('sleep-supplement','Sleep-EDF   /   100 Hz supplement')]):
    chart,counts=ax[:,i]
    sample=[r for r in curves if r['study']==study and r['kind']=='injected']
    chart.set_title(title,loc='left',weight='bold')
    for level in [.5,.75,.9]:
        chart.axvline(level,color='#c6ced8',ls='--',lw=1)
    for j,m in enumerate('ABC'):
        for sid in sorted({r['sid'] for r in sample}):
            q=[r for r in sample if r['method']==m and r['sid']==sid]
            chart.plot([float(r['residual']) for r in q],[float(r['outside']) for r in q],color=colors[j],lw=1.5,alpha=.8,markevery=[-1],marker='o',ms=4)
    chart.set_xlabel('Injected EOG residual  (1 = unmodified)')
    chart.set_ylabel('Outside-mask RMS error (µV)')
    chart.set_xlim(left=0)
    chart.set_ylim(bottom=-.2)
    counts.set_title('Participants reaching each target  /  6',loc='left',weight='bold',fontsize=11)
    for k,target in enumerate(['0.5','0.75','0.9']):
        groups=[{r['sid'] for r in rows if r['kind']=='injected' and r['target']==target and r['study']==study and r['method']==m and r['reachable']=='True'} for m in 'ABC']
        for j,g in enumerate(groups+[set.intersection(*groups)]):
            x=k+.19*(j-1.5)
            counts.bar(x,len(g),width=.17,color=(colors+['#303443'])[j])
            counts.text(x,len(g)+.14,str(len(g)),ha='center',fontsize=10)
    counts.set_xticks(range(3),['50%','75%','90%'])
    counts.set_ylim(0,7)
    counts.set_yticks([0,2,4,6])
    counts.set_ylabel('Participants')
    for a in [chart,counts]:
        a.spines[['top','right']].set_visible(False)
        a.grid(axis='y',color='#e6ebef')
        a.set_axisbelow(True)
fig.text(.09,.03,'One line per participant and method. Dark bars show joint support for A, B and C. Sleep arms are offline diagnostics.',fontsize=10)
fig.savefig(root/'matched.png',dpi=165)
