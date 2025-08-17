import express from 'express';
import session from 'express-session';
import cors from 'cors';
import { MongoClient } from 'mongodb';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
dotenv.config(); // must be BEFORE using process.env


const app = express();
const PORT = 3000;

// ES Modules __dirname fix
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// MongoDB setup
const uri =process.env.MONGO_URI;

const client = new MongoClient(uri, { tls: true });

const dbName = process.env.DB_NAME;
let db;




const ADMIN_USERNAME = process.env.ADMIN_USERNAME;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

async function connectDB() {
    await client.connect();
    console.log("Connected to MongoDB");
    db = client.db(dbName);
}
connectDB();

// Middleware
app.use(cors({
    origin: 'http://127.0.0.1:5500', // update if frontend domain changes
    credentials: true
}));
app.use(express.json());
app.use(session({
    secret: 'madamji1922',
    resave: false,
    saveUninitialized: true,
    cookie: { secure: false } // set to true in production with HTTPS
}));

// Serve frontend from backend/frontend folder
app.use(express.static(path.join(__dirname, 'frontend')));


app.get('/ping', (req,res)=> res.send('ok'))

// Login route
app.post('/login', async (req, res) => {
    const { username, password } = req.body;

    // Admin check
    if(username === ADMIN_USERNAME && password === ADMIN_PASSWORD) {
        req.session.authenticated = true;
        req.session.role = 'admin';
        req.session.user = { username: ADMIN_USERNAME, name: 'Admin' };
        return res.json({ success: true, redirect: '/admin.html' });
    }

   // Pharmacy check
const pharmacyUser = await db.collection('users').findOne({ username, password });
if(pharmacyUser) {
    req.session.authenticated = true;
    req.session.role = 'pharmacy';
    req.session.user = { 
        username: pharmacyUser.username, 
        name: pharmacyUser.name || pharmacyUser.username, 
        
        role: 'pharmacy',
        // store any additional pharmacy info here if needed
        totalSales: pharmacyUser.totalSales || 0
    };
    return res.json({ success: true, redirect: '/pharmacy.html' });
}

    // Employee check
    const employeeUser = await db.collection('employee').findOne({ username, password });
    if(employeeUser) {
        req.session.authenticated = true;
        req.session.role = 'employee';
       req.session.user = { 
  username: employeeUser.username, 
  name: employeeUser.name || employeeUser.username, 
  role: 'employee',
  branch: employeeUser.branch || ''
};


        return res.json({ success: true, redirect: '/employee.html' });
    }

    return res.json({ success: false, message: 'Invalid username or password' });
});

// Middleware to protect pages
app.use('/admin.html', (req, res, next) => {
    if(req.session.authenticated && req.session.role === 'admin') next();
    else res.status(401).send('Unauthorized');
});

app.use('/pharmacy.html', (req, res, next) => {
    if(req.session.authenticated && req.session.role === 'pharmacy') next();
    else res.status(401).send('Unauthorized');
});

// Get logged-in pharmacy info (with real total sales)
app.get('/pharmacy-info', async (req, res) => {
  if(req.session.authenticated && req.session.role === 'pharmacy') {
    const username = req.session.user.username;

    // Calculate total sale from all days
    const result = await db.collection('sales').aggregate([
      { $match: { pharmacyUsername: username } },
      { $unwind: '$sales' },
      { $group: { _id: null, total: { $sum: '$sales.amount' } } }
    ]).toArray();

    const totalSales = result.length ? result[0].total : 0;

    return res.json({
      success: true,
      user: {
        username,
        name: req.session.user.name,
        role: 'pharmacy',
        totalSales
      }
    });
  }
  return res.status(401).json({ success: false, message: 'Unauthorized' });
});




// Add sale
app.post('/add-sale', async (req, res) => {
  if(!req.session.authenticated || req.session.role !== 'pharmacy') 
    return res.status(401).json({ success: false, message: 'Unauthorized' });

  const { medicineName, price, paymentType, amount } = req.body;
  const pharmacy = req.session.user;
  const today = new Date().toISOString().split('T')[0];
  const salesCollection = db.collection('sales');

  let todayDoc = await salesCollection.findOne({ pharmacyUsername: pharmacy.username, date: today });
  if(!todayDoc) {
    todayDoc = { pharmacyUsername: pharmacy.username, pharmacyName: pharmacy.name, date: today, sales: [] };
    await salesCollection.insertOne(todayDoc);
  }

  const serial = todayDoc.sales.length + 1;
  const timeNow = new Date();
  const sale = {
    serial,
    medicineName,
    price,
    paymentType,
    amount,
    time: timeNow.toLocaleTimeString(),
    dateTime: timeNow.toISOString()
  };

  await salesCollection.updateOne(
    { pharmacyUsername: pharmacy.username, date: today },
    { $push: { sales: sale } }
  );

  res.json({ success: true, message: 'Sale added', sale });
});
app.get('/today-sales', async (req, res) => {
  if (!req.session.authenticated || req.session.role !== 'pharmacy')
    return res.status(401).json({ success: false, message: 'Unauthorized' });

  const pharmacy = req.session.user;
  const today     = new Date().toISOString().split('T')[0];

  const todayDoc = await db.collection('sales').findOne({
    pharmacyUsername: pharmacy.username,
    date: today
  });

  res.json({
    success: true,
    sales: todayDoc ? todayDoc.sales : [],
    openingBalance: todayDoc ? (todayDoc.openingBalance || 0) : 0
  });
});


app.get('/past-sales', async (req, res) => {
  if(!req.session.authenticated || req.session.role !== 'pharmacy') {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  const pharmacy = req.session.user;
  const today = new Date().toISOString().split('T')[0];

  const salesCollection = db.collection('sales');
  const past = await salesCollection.find({
    pharmacyUsername: pharmacy.username,
    date: { $ne: today }
  }).toArray();

  res.json({ success: true, sales: past });
});


app.post('/set-opening-balance', async (req, res) => {
  if(!req.session.authenticated || req.session.role !== 'pharmacy') {
    return res.status(401).json({ success:false, message:'Unauthorized' });
  }

  const { openingBalance } = req.body;
  const pharmacy = req.session.user;
  const today   = new Date().toISOString().split('T')[0];

  const salesCollection = db.collection('sales');

  // make sure the daily document exists first
  let doc = await salesCollection.findOne({ pharmacyUsername: pharmacy.username, date: today });
  if(!doc){
    await salesCollection.insertOne({
      pharmacyUsername: pharmacy.username,
      pharmacyName: pharmacy.name,
      date: today,
      openingBalance: Number(openingBalance),
      sales:[]
    });
  } else {
    await salesCollection.updateOne(
      { pharmacyUsername: pharmacy.username, date: today },
      { $set: { openingBalance: Number(openingBalance) } }
    );
  }

  res.json({ success:true });
});

app.use('/employee.html', (req, res, next) => {
    if(req.session.authenticated && req.session.role === 'employee') next();
    else res.status(401).send('Unauthorized');
});

// API to get logged-in employee info
app.get('/employee-info', (req, res) => {
    if(req.session.authenticated && req.session.role === 'employee') {
        return res.json({ success: true, user: req.session.user });
    }
    return res.status(401).json({ success: false, message: 'Unauthorized' });
});

// Mark attendance
app.post('/attendance', async (req, res) => {
    if (!req.session.authenticated || req.session.role !== 'employee') {
        return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const user = req.session.user;
    const today = new Date();
    const dateStr = today.toISOString().split('T')[0]; // YYYY-MM-DD

    const attendanceCollection = db.collection('attendance');

    // Check if attendance already exists for today
    const existing = await attendanceCollection.findOne({
        employeeId: user.username, // or _id if you store ObjectId
        date: dateStr
    });

    if (existing) {
        return res.json({ success: false, message: 'Attendance already marked' });
    }

    // Insert attendance
    await attendanceCollection.insertOne({
  employeeId: user.username,
  name: user.name,
  branch: user.branch,         // <-- add this line
  date: dateStr,
  status: 'present',
  checkIn: today.toLocaleTimeString()
});    return res.json({ success: true, message: 'Attendance marked successfully' });
});

// Get attendance of employees working in this pharmacy's branch
app.get('/branch-attendance', async (req, res) => {
  if (!req.session.authenticated || req.session.role !== 'pharmacy') {
    return res.status(401).json({ success:false });
  }

  // pharmacy.name = branch name (eg "Crossing Branch")
  const branchName = req.session.user.name;
  
  const today = new Date();
  const month = today.getMonth()+1;
  const year  = today.getFullYear();
  const prefix = `${year}-${String(month).padStart(2,"0")}-`;

  const records = await db.collection('attendance').find({
    branch: branchName,
    date: { $regex: `^${prefix}` }
  }).toArray();

  res.json({ success:true, records });
});


// Check attendance status for logged-in employee
app.get('/attendance-status', async (req, res) => {
    if (!req.session.authenticated || req.session.role !== 'employee') {
        return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const user = req.session.user;
    const today = new Date().toISOString().split('T')[0];

    const attendanceCollection = db.collection('attendance');

    const existing = await attendanceCollection.findOne({
        employeeId: user.username,
        date: today
    });

    if (existing) {
        return res.json({ marked: true });
    } else {
        return res.json({ marked: false });
    }
});

app.get('/attendance-month', async (req, res) => {
    if(!req.session.authenticated || req.session.role !== 'employee') {
        return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const user = req.session.user;
    const today = new Date();
    const month = today.getMonth(); // 0-11
    const year = today.getFullYear();

    const attendanceCollection = db.collection('attendance');

    const records = await attendanceCollection.find({
        employeeId: user.username,
        date: { $regex: `^${year}-${(month+1).toString().padStart(2,'0')}-` }
    }).toArray();

    res.json({ success: true, records });
});


// admin: get pharmacy detail + all sales
app.get('/admin-pharmacy-info', async (req,res)=>{
  if(!req.session.authenticated || req.session.role !== 'admin'){
    return res.status(401).json({ success:false });
  }

  const username = req.query.username;
  const user = await db.collection('users').findOne({ username });
  if(!user) return res.json({ success:false, message:'Pharmacy not found' });

  const sales = await db.collection('sales').find({ pharmacyUsername: username }).toArray();

  res.json({
    success:true,
    pharmacy: { username: user.username, name: user.name },
    sales
  });
});

app.get('/admin-pharmacy-employees', async (req,res)=>{
  if(!req.session.authenticated || req.session.role !== 'admin'){
    return res.status(401).json({ success:false });
  }
  const username = req.query.username;
  // get branch name from the pharmacy user doc
  const pharmacy = await db.collection('users').findOne({ username });
  if(!pharmacy) return res.json({ success:false });

  const branchName = pharmacy.name; // branch name is stored in "name"
  const employees = await db.collection('employee').find({ branch: branchName }).toArray();
  res.json({ success:true, employees });
});

// return full attendance of a single employee
app.get('/admin-employee-attendance', async (req,res)=>{
  if(!req.session.authenticated || req.session.role !== 'admin'){
    return res.status(401).json({ success:false});
  }
  const username = req.query.username;
  const records = await db.collection('attendance').find({ employeeId: username }).toArray();
  res.json({ success:true, records });
});

// Get all employees
app.get('/admin-all-employees', async (req,res)=>{
  if(!req.session.authenticated || req.session.role!=='admin')
    return res.status(401).json({success:false});

  const employees = await db.collection('employee').find().toArray();
  res.json({success:true, employees});
});

// Update employee
app.post('/admin-update-employee', async (req,res)=>{
  if(!req.session.authenticated || req.session.role!=='admin')
    return res.status(401).json({success:false});
  const {username, name, password, branch} = req.body;
  await db.collection('employee').updateOne(
    {username},
    {$set:{name, password, branch}}
  );
  res.json({success:true, message:'Employee updated'});
});

// Delete employee
app.post('/admin-delete-employee', async (req,res)=>{
  if(!req.session.authenticated || req.session.role!=='admin')
    return res.status(401).json({success:false});
  const {username} = req.body;
  await db.collection('employee').deleteOne({username});
  res.json({success:true, message:'Employee deleted'});
});

// Add new employee
app.post('/admin-add-employee', async (req,res)=>{
  if(!req.session.authenticated || req.session.role!=='admin')
    return res.status(401).json({success:false});
  const {username, name, password, branch} = req.body;
  await db.collection('employee').insertOne({username,name,password,branch,role:'employee'});
  res.json({success:true, message:'Employee added'});
});
// Add medicine purchase (for pharmacy user)
app.post('/add-medicine-purchase', async (req, res) => {
  if(!req.session.authenticated || req.session.role !== 'pharmacy') {
    return res.status(401).json({ success:false, message:'Unauthorized' });
  }

  const { pharmacy, medicineName, quantity, price } = req.body;
  if(!pharmacy || !medicineName || !quantity || !price)
    return res.json({ success:false, message:'All fields are required' });

  try {
    const purchase = {
      medicineName,
      quantity: Number(quantity),
      price: Number(price),
      date: new Date()
    };

    // Use upsert: create a document for the pharmacy if it doesn't exist
    await db.collection('PharmacyPurchase').updateOne(
      { pharmacyUsername: pharmacy },
      { $push: { purchases: purchase } },
      { upsert: true }
    );

    res.json({ success:true, message:'Medicine purchase added successfully' });
  } catch(err) {
    console.error(err);
    res.json({ success:false, message:'Database error' });
  }
});

// Get all purchases for a pharmacy
app.get('/pharmacy-purchases', async (req, res) => {
  const username = req.query.username;

  if(!req.session.authenticated || req.session.role !== 'pharmacy') {
    return res.status(401).json({ success:false, message:'Unauthorized' });
  }

  if(!username) return res.json({ success:false, message:'No pharmacy selected' });

  try {
    // Get pharmacy info
    const pharmacy = await db.collection('users').findOne({ username });
    if(!pharmacy) return res.json({ success:false, message:'Pharmacy not found' });

    // Get purchases array
    const purchaseDoc = await db.collection('PharmacyPurchase').findOne({ pharmacyUsername: username });
    const purchases = purchaseDoc?.purchases || [];

    res.json({ success:true, pharmacy, purchases });
  } catch(err) {
    console.error(err);
    res.json({ success:false, message:'Error fetching purchases' });
  }
});

// Start server
app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
});
