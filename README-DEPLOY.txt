AI BUSINESS ROBOT - SERVER + DATABASE
Deploy Guide (Phone se, Roman-Urdu)
Since 2026 | Owner: Rashid Ali | Helpline WhatsApp: 03430391598
==============================================================

YE SERVER KYA KAREGA?
- Asal user register / login (har banda apna account)
- Admin ko asal numbers: total users, trial users, premium users,
  expired, blocked, naye users aaj / haftay / mahinay mein
- Referral tracking: kis ne kis ko invite kiya
- 7 din free trial + subscription tracking
  (Rs.5000 / 6 Months, Rs.5000 / 1 Year, $99 doosre mulkon ke liye)
- Support tickets
- Har user ke business records server par save
  (shop, hotel, restaurant, school, clinic, khata, invoice waghera)
- AI API key sirf server par mehfooz, website mein kabhi nahi jayegi

PEHLE YE SAMAJH LEIN
- Website (ai-business-robot.netlify.app) waisi hi rahegi.
  Ye server us ke peeche database ka kaam karega.
- Server Render par chalega, database Render Postgres mein hoga.
- GitHub par code upload karna hai, phir Render usay chalayega.
- Password aur secret key kabhi GitHub par mat likhein.
  Wo sirf Render ke Environment mein likhne hain.

==============================================================
STEP 1 - GITHUB PAR CODE UPLOAD (Phone se)
==============================================================
1. Chrome mein github.com kholein, login karein.
2. Upar + par tap karein, "New repository" chunein.
3. Repository name likhein: ai-business-robot-server
4. "Public" rehne dein ya "Private" kar dein (Private behtar hai).
5. "Create repository" dabayein.
6. Agli screen par "uploading an existing file" wale link par tap karein.
7. Zip file pehle phone mein extract karein, phir andar wali
   ye files select karke upload karein:
   - server.js
   - package.json
   - render.yaml
   - README-DEPLOY.txt
   - .env.example
   (node_modules ya database file upload NAHI karni.)
8. Neeche "Commit changes" dabayein.

==============================================================
STEP 2 - RENDER PAR DATABASE BANAYEIN
==============================================================
1. Chrome mein render.com kholein, login karein (GitHub se login asan hai).
2. "New +" par tap karein, "Postgres" chunein.
3. Name likhein: ai-business-robot-db
4. Plan "Free" chunein, "Create Database" dabayein.
5. Database ban jaye to us page par "Connections" mein
   "Internal Database URL" milega. Ye baad mein chahiye hoga,
   isay kisi ko mat bhejein.

NOTE: Render ka Free Postgres hamesha ke liye nahi hota,
kuch arsay baad expire ho sakta hai (Render ki policy badalti rehti hai).
Jab earning shuru ho jaye to paid database lena behtar hoga,
warna users ka data khatam ho sakta hai.

==============================================================
STEP 3 - RENDER PAR SERVER BANAYEIN
==============================================================
1. Render mein "New +" par tap karein, "Web Service" chunein.
2. "Build and deploy from a Git repository" chunein.
3. Apni GitHub repository "ai-business-robot-server" connect karein.
4. Settings ye rakhein:
   - Name: ai-business-robot-server
   - Runtime: Node
   - Build Command: npm install
   - Start Command: npm start
   - Plan: Free
5. Abhi "Create Web Service" NA dabayein, pehle Step 4 karein.
   Agar screen par Environment Variables ka hissa hai to wahin
   Step 4 wali values likh dein, phir Create dabayein.

NOTE: Render Free web service kuch dair use na ho to so jata hai.
Pehli dafa khulne mein 30-60 second lag sakte hain. Ye normal hai.

==============================================================
STEP 4 - ENVIRONMENT VARIABLES (Secret Settings)
==============================================================
Render Web Service page par: Environment > Add Environment Variable.
Ye sab ek ek karke likhein:

DATABASE_URL     = Step 2 wala Internal Database URL paste karein
JWT_SECRET       = koi lambi random line likhein, kam az kam 32 characters
                   (misal: apni marzi ke harf aur number mila kar)
ADMIN_NAME       = Rashid Ali
ADMIN_EMAIL      = aap ki apni email (admin login ke liye)
ADMIN_PASSWORD   = mazboot password jo sirf aap ko pata ho
CORS_ORIGINS     = https://ai-business-robot.netlify.app

AI ke liye (optional, baad mein bhi lag sakta hai):
AI_API_KEY       = aap ki AI API key (sirf yahan, kahin aur nahi)
AI_MODEL         = gpt-4o-mini

Phir "Save Changes" dabayein. Server khud dobara start ho jayega.

==============================================================
STEP 5 - CHECK KAREIN SERVER CHAL RAHA HAI
==============================================================
1. Render page par upar server ka link milega, jaisay:
   https://ai-business-robot-server.onrender.com
2. Wo link Chrome mein kholein. Ye likha aana chahiye:
   {"app":"AI BUSINESS ROBOT Server","status":"running",...}
3. Link ke aakhir mein /api/health laga kar bhi check karein:
   https://ai-business-robot-server.onrender.com/api/health
   {"ok":true,...} aaye to sab theek hai.
4. Admin login: ADMIN_EMAIL aur ADMIN_PASSWORD se hoga
   (website/app ke login se, jab wo server se connect ho jaye).

==============================================================
STEP 6 - WEBSITE KO SERVER SE CONNECT KARNA
==============================================================
Server chal jane ke baad website ko is server ka link dena hoga
taake register/login, admin stats aur referral asal database se chalein.
Server ka link mil jaye to wo link bhej dein, website update kar di jayegi.
Tab tak website pehle ki tarah phone par data save karke chalti rahegi.

==============================================================
PRICE (Admin baad mein badal sakta hai)
==============================================================
- 7 Days FREE Trial
- Rs.5000 / 6 Months Full Access
- Rs.5000 / 1 Year Full Access (Pakistan)
- $99 / 1 Year (doosre mulk)
Payment: Easypaisa 03430391598 (Abdul Waheed)
         JazzCash 03023655482 (Rashid Ali)
Payment verify karke Admin package activate karega.
Screenshot dekh kar package kabhi activate na karein,
pehle apni Easypaisa/JazzCash History check karein.

==============================================================
MASLA HO TO
==============================================================
- Render page par "Logs" tab mein error likha aata hai.
  Us ka screenshot bhej dein, wahin se fix bata diya jayega.
- "JWT_SECRET" wala error aaye to Step 4 dobara check karein.
- Database error aaye to DATABASE_URL dobara paste karein
  (Internal Database URL, External wala nahi).
