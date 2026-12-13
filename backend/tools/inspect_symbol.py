import json, urllib.request
d = json.load(urllib.request.urlopen('http://127.0.0.1:8000/api/candles?symbol=2330&interval=1d&limit=300'))
b = d['bars']; i = d['indicators']
print('bar0', b[0])
print('barLast', b[-1])
print('ma60 head', i['ma']['60'][:3])
print('ma20 tail', i['ma']['20'][-3:])
closes = [x['close'] for x in b if x['close'] is not None]
highs = [x['high'] for x in b if x['high'] is not None]
print('n', len(b), 'maxclose', max(closes), 'maxhigh', max(highs))
print('ma60 max', max(v for v in i['ma']['60'] if v is not None))
print('kdx sample', i['kdj']['k'][-3:], i['kdj']['d'][-3:])