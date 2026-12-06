import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { firestore } from '../src/config/gcp.js';

const USERS = [
  {
    user_id: 'usr_admin',
    email: 'admin@ucab.edu.ve',
    password: 'Admin123!',
    global_role: 'Administrador',
  },
  {
    user_id: 'usr_dev',
    email: 'dev@ucab.edu.ve',
    password: 'Dev12345!',
    global_role: 'Desarrollador',
  },
  {
    user_id: 'usr_auditor',
    email: 'auditor@ucab.edu.ve',
    password: 'Auditor123!',
    global_role: 'Auditor',
  },
];

const PROJECT_ID = 'proj_pagos_core';
const MEMBERS = {
  usr_admin: 'Administrador',
  usr_dev: 'Desarrollador',
  usr_auditor: 'Auditor',
};

async function seed() {
  const now = new Date();

  for (const user of USERS) {
    const password_hash = await bcrypt.hash(user.password, 10);
    await firestore
      .collection('users')
      .doc(user.user_id)
      .set(
        {
          user_id: user.user_id,
          email: user.email.toLowerCase(),
          password_hash,
          global_role: user.global_role,
          active: true,
          created_at: now,
        },
        { merge: true }
      );
    console.log(`Usuario asegurado: ${user.email} (${user.global_role})`);
  }

  const projectRef = firestore.collection('projects').doc(PROJECT_ID);
  const projectSnap = await projectRef.get();

  if (!projectSnap.exists) {
    await projectRef.set({
      project_id: PROJECT_ID,
      name: 'Proyecto Core Pagos',
      environments: ['dev', 'staging', 'prod'],
      members: MEMBERS,
      service_tokens: [],
      created_at: now,
    });
    console.log(`Proyecto creado: ${PROJECT_ID}`);
  } else {
    const currentMembers = projectSnap.data().members || {};
    await projectRef.set(
      {
        environments: ['dev', 'staging', 'prod'],
        members: { ...currentMembers, ...MEMBERS },
      },
      { merge: true }
    );
    console.log(`Proyecto actualizado (idempotente): ${PROJECT_ID}`);
  }

  console.log('\nCredenciales de prueba:');
  for (const user of USERS) {
    console.log(`- ${user.email} / ${user.password} (${user.global_role})`);
  }
  console.log(`\nProyecto: ${PROJECT_ID} con entornos dev, staging y prod`);
}

seed()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error('Error ejecutando el seed:', error);
    process.exit(1);
  });
