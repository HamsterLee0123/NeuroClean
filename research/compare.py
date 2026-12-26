"""Evaluate deployed full-strength paths, including mirror padding and overlap."""
import csv
import json
import sys
from pathlib import Path
import numpy as np
from train import mix, scores, baseline
from sleep import network, denoise
from upgrade import parts


if __name__ == '__main__':
    _, val, test = parts(Path(sys.argv[1]))
    candidates = ['cnn','unet','T','F','mlp']
    models = {k:network(k) for k in candidates+['syn_mlp','syn_T','syn_F']}
    rows = []
    for subset, data in [('validation', val), ('test', test)]:
        for i, kind in enumerate(['EOG','EMG','clean']):
            for snr in ([-5,0,5] if i<2 else [None]):
                x,y = [v.numpy() for v in mix(data,snr,i)] if i<2 else [data[0].numpy()]*2
                for k in [*models, 'bandpass','neural']:
                    pred = denoise(x,models[k]) if k in models else baseline(x,k)
                    row = scores(y,pred,x if i<2 else None,sigma=True)
                    rows.append(dict(subset=subset,condition=kind,snr=snr,model=k,**row))
                print(subset,kind,snr,flush=True)
    with open('research/compare.csv','w',newline='') as out:
        w = csv.DictWriter(out,rows[0].keys(),lineterminator='\n')
        w.writeheader()
        w.writerows(rows)
    for k in candidates:
        print(k,np.mean([r['RRMSE']+r['PSD_RRMSE'] for r in rows
                         if r['model']==k and r['subset']=='validation' and r['snr'] is not None])/2)
