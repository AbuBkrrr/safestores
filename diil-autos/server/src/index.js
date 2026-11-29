const app = require('./app');
const { schedule } = require('./backup');
const port = Number(process.env.PORT) || 4100;
app.listen(port, () => console.log(`DiiL Autos running on port ${port}`));
schedule();
