"""Sleep-EDF pilot. Pass the directory containing sleep-cassette/."""
import json
import sys
import hashlib
from pathlib import Path

import numpy as np
import pyedflib
from scipy.signal import welch
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import accuracy_score, f1_score, cohen_kappa_score, confusion_matrix
from sklearn.model_selection import GroupKFold
SEED = 4821

STAGES = ['W','N1','N2','N3','REM']


def weights_path(kind):
    if kind.startswith("real_"):
        return Path("model/real.js")
    if kind.startswith("syn_"):
        return Path("research/controls.json")
    if kind == "mlp":
        return Path("model/mask.js")
    return Path("model/lab-weights.js" if kind in ("T", "F") else "model/deep-weights.js")


def network(kind):
    from train import Denoiser, torch
    from upgrade import Mask
    key = kind.removeprefix('syn_').removeprefix('real_')
    model = Mask() if key == "mlp" else Denoiser(key)
    if kind.startswith('syn_'):
        state = json.loads(weights_path(kind).read_text())[key]
        model.load_state_dict({k:torch.tensor(v) for k,v in state.items()})
        return model.eval()
    data = weights_path(kind).read_text().split('=',1)[1].strip().rstrip(';')
    weights = json.loads(data)
    if kind.startswith("real_"):
        layers = weights["models"][key]["layers"]
    elif key == "mlp":
        layers = weights
    else:
        layers = weights[key]["layers"] if key in ("T", "F") else weights[key]
    modules = model.net[::2] if key == "mlp" else model.layers
    for layer, params in zip(modules, layers, strict=True):
        if key != "mlp":
            assert layer.dilation[0] == params["d"]
        layer.load_state_dict(dict(weight=torch.tensor(params['w']).view_as(layer.weight),
                                   bias=torch.tensor(params['b'])))
    return model.eval()


def denoise(x, model):
    import torch
    # Reflect at each 30 s epoch boundary; 50% overlap with periodic Hann.
    blocks = torch.from_numpy(np.pad(x, ((0,0),(100,100)),mode='reflect')).unfold(1,200,100)
    flat = blocks.reshape(-1,200)
    scale = flat.std(1, correction=0, keepdim=True)
    z = (flat-flat.mean(1,True))/scale.clamp_min(1e-9)
    with torch.no_grad():
        residual = torch.cat([v-model(v) for v in z.split(256)])*scale
    r = residual.view_as(blocks)*torch.hann_window(200)
    return x-(r[:,:-1,100:]+r[:,1:,:100]).reshape(x.shape).numpy()


def epochs(root, subject, channel="EEG Fpz-Cz"):
    def file(suffix):
        return next((root/'sleep-cassette').glob(f'SC4{subject:02d}1*-{suffix}.edf'))
    with pyedflib.EdfReader(str(file('PSG'))) as rec:
        i = rec.getSignalLabels().index(channel)
        assert rec.getPhysicalDimension(i) == 'uV'
        assert rec.getSampleFrequency(i) == 100
        start = rec.getStartdatetime()
        signal = rec.readSignal(i).astype('float32')
    with pyedflib.EdfReader(str(file('Hypnogram'))) as ann:
        assert ann.getStartdatetime() == start
        t,d,labels = ann.readAnnotations()
    codes = dict(W=0, R=4, **{'1':1,'2':2,'3':3,'4':3})
    y = np.full(len(signal)//3000,-1)
    for a,b,l in zip(t,d,labels):
        assert a%30 == b%30 == 0
        y[int(a/30):int((a+b)/30)] = codes.get(l.removeprefix('Sleep stage '),-1)
    asleep = np.flatnonzero(y>0)
    idx = np.arange(max(0,asleep[0]-60),min(len(y),asleep[-1]+61))
    idx = idx[y[idx]>=0]
    return signal[:len(y)*3000].reshape(-1,3000)[idx], y[idx]


def features(x):
    f,p = welch(x,100,nperseg=400)
    bands = [.5,2,4,8,11,13,16,20,30,40]
    power = np.stack([p[:,(f>=a)&(f<b)].sum(1) for a,b in zip(bands,bands[1:])],1)
    logp = np.log(power+1e-9)
    return np.c_[logp, logp-np.log(power.sum(1,keepdims=True)+1e-9)]


def score(y,p):
    return dict(accuracy=accuracy_score(y,p), macroF1=f1_score(y,p,labels=range(5),average='macro',zero_division=0),
                kappa=cohen_kappa_score(y,p), confusion=confusion_matrix(y,p,labels=range(5)).tolist())


if __name__ == '__main__':
    root = Path(sys.argv[1])
    for row in Path('research/sleep.sha256').read_text().splitlines():
        digest,name = row.split()
        assert hashlib.sha256((root/name).read_bytes()).hexdigest()==digest
    lab = "--lab" in sys.argv[2:]
    kinds = ["T", "F"] if lab else ["cnn", "unet"]
    upgrade = "--upgrade" in sys.argv[2:]
    if upgrade:
        from train import baseline
        kinds = ["mlp", "syn_mlp", "syn_T", "syn_F", "bandpass", "neural"]
    real = "--real" in sys.argv[2:]
    if real:
        assert not lab and not upgrade
        kinds = ["real_T","real_F"]
    models = {k:network(k) for k in kinds if k not in ["neural", "bandpass"]}
    data = {k:[] for k in ['raw',*kinds]}
    labels, groups = [], []
    for subject in range(10):
        x,y = epochs(root,subject)
        labels.extend(y)
        groups.extend([subject]*len(y))
        data['raw'].append(features(x))
        for k,m in models.items():
            data[k].append(features(denoise(x,m)))
        if upgrade:
            for k in ["neural", "bandpass"]:
                data[k].append(features(baseline(x,k)))
        print(subject,len(y),flush=True)
    y,groups = np.array(labels),np.array(groups)
    data = {k:np.concatenate(v) for k,v in data.items()}
    pred = {k:np.empty_like(y) for k in data}
    matched = {k:np.empty_like(y) for k in kinds}
    report = dict(stages=STAGES,epochs=len(y),test_groups=[])
    for train,test in GroupKFold(5).split(data['raw'],y,groups):
        report['test_groups'].append(np.unique(groups[test]).tolist())
        clf = RandomForestClassifier(n_estimators=120,random_state=SEED,class_weight='balanced',n_jobs=2)
        clf.fit(data['raw'][train],y[train])
        for k,v in data.items():
            pred[k][test] = clf.predict(v[test])
        for k in kinds:
            clf.fit(data[k][train],y[train])
            matched[k][test] = clf.predict(data[k][test])
    report['matched'] = {k:score(y,v) for k,v in matched.items()}
    report['weights_sha256'] = hashlib.sha256(weights_path(kinds[0]).read_bytes()).hexdigest()
    report['pooled'] = {k:score(y,v) for k,v in pred.items()}
    report['subjects'] = [{k:score(y[groups==i],v[groups==i]) for k,v in pred.items()} for i in range(10)]
    output = Path("research/lab-sleep.json" if lab else "research/sleep.json")
    if upgrade:
        report["weights_sha256"] = {k:hashlib.sha256(weights_path(k).read_bytes()).hexdigest() for k in models}
        output = Path("research/upgrade-sleep.json")
    if real:
        output = Path("model/real-sleep.js")
        output.write_text("export const sleepReal = "+json.dumps(report,allow_nan=False)+";\n")
        sys.exit()
    output.write_text(json.dumps(report,indent=2,allow_nan=False)+'\n')
