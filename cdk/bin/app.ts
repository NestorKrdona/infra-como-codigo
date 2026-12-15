#!/usr/bin/env node
import { App } from 'aws-cdk-lib'
import { KmsVaultStack } from '../lib/kms-vault-stack'
import { StorageStack } from '../lib/storage-stack'
import { CiDiffStack } from '../lib/ci-diff-stack'

/**
 * Infraestructura AWS de Merkiai como código (HU-362 · HU-517). Un juego de stacks
 * por entorno, elegido con `-c env=test|dev|prod`:
 *   - MerkiaiKmsVault-<env>: KEK del vault + usuario IAM mínimo del console.
 *   - MerkiaiStorage-<env>:  bucket S3 de respaldos (KMS, versionado, ciclo de vida).
 *   - MerkiaiCiDiff (opcional, una vez por cuenta, `-c githubRepo=owner/repo`): rol
 *     OIDC de solo lectura para `cdk diff` en los pull requests.
 *
 *   cdk synth -c env=test
 *   cdk diff  -c env=prod   # en la cuenta/perfil AWS de producción
 */
const app = new App()
const envName = (app.node.tryGetContext('env') as string | undefined) ?? 'dev'

if (!['test', 'dev', 'prod'].includes(envName)) {
  throw new Error(`env inválido: "${envName}". Usa -c env=test|dev|prod`)
}

// La cuenta/región salen del perfil AWS activo (CDK_DEFAULT_*). Para prod, usa el
// perfil/cuenta de producción (aislamiento por cuenta, ADR-007).
const env = { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION }
const tags = { proyecto: 'merkiai', entorno: envName }

new KmsVaultStack(app, `MerkiaiKmsVault-${envName}`, {
  envName, env, tags,
  description: `Merkiai KMS vault (${envName}) · HU-362/ADR-007`,
})

new StorageStack(app, `MerkiaiStorage-${envName}`, {
  envName, env, tags,
  description: `Merkiai respaldos S3 (${envName}) · HU-517`,
})

const githubRepo = app.node.tryGetContext('githubRepo') as string | undefined
if (githubRepo) {
  new CiDiffStack(app, 'MerkiaiCiDiff', {
    githubRepo, env, tags: { proyecto: 'merkiai' },
    createOidcProvider: app.node.tryGetContext('createOidcProvider') !== 'false',
    description: 'Merkiai · rol OIDC de solo lectura para cdk diff (HU-517)',
  })
}
