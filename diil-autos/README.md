# DiiL Autos

Workshop app for a car-electronics shop: brainbox (ECU) and key programming, and
general repairs. One workshop, used from the reception computer and phones, and
it keeps working without internet.

## What it does
- **Reception check-in**: find a returning customer by phone, plate or VIN, or add a new one. Record the car (or a device brought alone: ECU, key, cluster…), the complaint, mileage, fuel, items left in the car, damage, photos, and the customer's signature.
- **Job card** with number (DA-000123) and status flow: received → diagnosing → awaiting approval → approved → in progress → quality check → ready → released.
- **QR tags** for the car key, spare key, brainbox and parts; scan to open the job; track where each item is kept.
- **Brainbox records**: ECU type, part number, HW/SW version, operation, tool, plus the **original read and the written file**, each stored with a SHA-256 fingerprint and tied to the vehicle's VIN/plate.
- **Key records**: key type, transponder, keys made / total, tool, and the PIN / immobilizer data **encrypted (AES-256-GCM)**. Only technicians and the owner can see it, and every view is logged.
- **Quote / bill, payments** (cash, transfer, POS), **release** only with the 6-digit code on the customer's slip and the bill paid (owner can override).
- **Prints**: QR tags, the customer's check-in slip (with the release code), the invoice.
- **History** per vehicle and per customer; **export** everything about a customer (data + files).
- **Staff roles**: owner, receptionist, technician, cashier. **Activity log** of sign-ins, payments, releases and sensitive file/PIN access.
- **Backups**: automatic daily database snapshot + copy of every file (30 days kept), "Back up now" and download from the Backups page.
- **Offline**: install it from the browser (Add to Home screen / Install app). Screens open without internet; check-ins, notes, payments, photos and ECU files made offline are saved on the device and sent automatically when the internet is back.

## Run on the server
```bash
cd /opt/safestores && git pull && bash diil-autos/deploy.sh
```
Then add DNS **A records** for `diilautos.com.ng` and `www` pointing at the server, open https://diilautos.com.ng and create the owner account.

`diil-autos/.env` holds `DIIL_SECRET_KEY`. **Keep a copy of it somewhere safe**: without it the stored key PINs cannot be decrypted, even from a backup.

## Develop
```bash
cd diil-autos/server && npm install && npm test && npm start   # API on :4100
cd diil-autos/web && npm install && npm run dev                # app on :5173
```
