import asyncio, json, pathlib, sys
# backend 目錄由本檔位置推導，不寫死任何本機絕對路徑
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from app.net import make_client

async def main():
    c = make_client()
    r = await c.get('https://www.twse.com.tw/exchangeReport/STOCK_DAY', params={'response':'json','date':'20261101','stockNo':'3036'})
    print('status', r.status_code, 'loc', r.headers.get('location'), 'hist', [h.status_code for h in r.history])
    print(r.text[:300])
    r2 = await c.get('https://www.twse.com.tw/exchangeReport/STOCK_DAY', params={'response':'json','date':'20261101','stockNo':'2327'})
    print('status2', r2.status_code, 'hist', [h.status_code for h in r2.history], r2.text[:120])
    r3 = await c.get('https://api.binance.com/api/v3/ticker/24hr', params={'symbols': json.dumps(['BTCUSDT','ETHUSDT'], separators=(',',':'))})
    print('binance', r3.status_code, r3.text[:150])
    await c.aclose()

asyncio.run(main())
