"""Fetch public P3 and sleep recordings into an external data directory."""
import concurrent.futures, json, hashlib, re, sys
from pathlib import Path
from urllib.request import urlopen

root = Path(sys.argv[1])
root.mkdir(exist_ok=True,parents=True)
osf = 'https://api.osf.io/v2/nodes/etdkz/files/osfstorage/'
phys = 'https://physionet.org/files/sleep-edfx/1.0.0/'
def read(url):
    with urlopen(url,timeout=100) as response:
        return response.read()

def folders(id):
    return json.loads(read(osf+id+'/'))['data']

def get(task):
    name,url,sha = task
    path = root/name
    for attempt in range(3):
        try:
            data = path.read_bytes() if path.exists() else read(url)
            if hashlib.sha256(data).hexdigest()!=sha:
                raise ValueError('checksum mismatch')
            path.write_bytes(data)
            print(name,len(data),flush=True)
            return
        except Exception as e:
            if attempt==2:
                print(name,url,e,flush=True)
                raise

def p3(sub):
    folder = folders(sub['id'])[0]
    for row in folders(folder['id']):
        attr = row['attributes']
        if attr['name'].endswith(('eeg.fdt','events.tsv','channels.tsv','eeg.json')):
            get((attr['name'],row['links']['download'],attr['extra']['hashes']['sha256']))

if __name__=='__main__':
    files = [(name.split('/')[-1],phys+name,sha) for sha,name in
             (s.split() for s in read(phys+'SHA256SUMS.txt').decode().splitlines())
             if re.match('sleep-cassette/SC4(44|50|51|53|60|61|62|63)1.*edf$',name)]
    assert len(files)==16
    subjects=folders('60077b04ba010908a78927e9')[:8]
    assert [s['attributes']['name'] for s in subjects]==[f'sub-{i:03d}' for i in range(1,9)]
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        jobs=[pool.submit(p3,s) for s in subjects]+[pool.submit(get,f) for f in files]
        for j in jobs: j.result()
