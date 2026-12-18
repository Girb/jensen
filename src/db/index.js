import pgPromise from 'pg-promise';

const initOptions = {
    connect(client, dc, useCount) {
        const cp = client.connectionParameters;
        console.log('Connected to database:', cp.database);
    },
    error(err, e) {
        console.log(err);
    }
}

const pgp = pgPromise(initOptions);
const connectionString = 'postgres://postgres:postgres@hotblack:5432/kniksen2';
const db = pgp(connectionString);

db.connect()
  .then((obj) => {
    console.log('Connected to database');
    obj.done(); // success, release connection;
  })
  .catch((error) => {
    console.error('ERROR:', error.message);
  });

export default db;