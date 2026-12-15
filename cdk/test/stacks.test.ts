import { App } from 'aws-cdk-lib'
import { Template, Match } from 'aws-cdk-lib/assertions'
import { KmsVaultStack } from '../lib/kms-vault-stack'
import { StorageStack, backupsRetentionDays } from '../lib/storage-stack'
import { CiDiffStack } from '../lib/ci-diff-stack'

const synth = (envName: string) => {
  const app = new App()
  const vault = new KmsVaultStack(app, `V-${envName}`, { envName })
  const storage = new StorageStack(app, `S-${envName}`, { envName })
  return { vault: Template.fromStack(vault), storage: Template.fromStack(storage) }
}

describe('HU-362 · KMS vault', () => {
  it('KEK con rotación y alias por entorno', () => {
    const { vault } = synth('test')
    vault.hasResourceProperties('AWS::KMS::Key', { EnableKeyRotation: true })
    vault.hasResourceProperties('AWS::KMS::Alias', { AliasName: 'alias/merkiai-test-tenant-secrets' })
  })
  it('el usuario del vault no tiene permisos comodín', () => {
    const { vault } = synth('test')
    const policies = vault.findResources('AWS::IAM::Policy')
    const statements = Object.values(policies).flatMap((p) => (p as { Properties: { PolicyDocument: { Statement: Array<{ Action: string | string[]; Resource: unknown }> } } }).Properties.PolicyDocument.Statement)
    for (const s of statements) {
      expect([s.Action].flat()).not.toContain('kms:*')
      expect(s.Resource).not.toBe('*')
    }
  })
  it('prod retiene la llave; no-prod permite limpieza', () => {
    synth('prod').vault.hasResource('AWS::KMS::Key', { DeletionPolicy: 'Retain' })
    synth('test').vault.hasResource('AWS::KMS::Key', { DeletionPolicy: 'Delete' })
  })
})

describe('HU-517 · S3 de respaldos', () => {
  it('privado, cifrado con KMS, versionado y solo TLS', () => {
    const { storage } = synth('test')
    storage.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true },
      VersioningConfiguration: { Status: 'Enabled' },
      BucketEncryption: { ServerSideEncryptionConfiguration: [Match.objectLike({ BucketKeyEnabled: true, ServerSideEncryptionByDefault: Match.objectLike({ SSEAlgorithm: 'aws:kms' }) })] },
    })
    storage.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({ Effect: 'Deny', Condition: { Bool: { 'aws:SecureTransport': 'false' } } })]) },
    })
  })
  it('retención por entorno en el ciclo de vida', () => {
    expect(backupsRetentionDays('prod')).toBe(365)
    expect(backupsRetentionDays('test')).toBe(90)
    synth('prod').storage.hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: { Rules: Match.arrayWith([Match.objectLike({ Prefix: 'backups/', ExpirationInDays: 365, Status: 'Enabled' })]) },
    })
    synth('prod').storage.hasResource('AWS::S3::Bucket', { DeletionPolicy: 'Retain' })
  })
  it('el usuario de respaldos solo escribe y lee bajo backups/ (no borra)', () => {
    const { storage } = synth('test')
    const statements = Object.values(storage.findResources('AWS::IAM::Policy')).flatMap((p) => (p as { Properties: { PolicyDocument: { Statement: Array<{ Action: string | string[] }> } } }).Properties.PolicyDocument.Statement)
    const actions = statements.flatMap((s) => [s.Action].flat())
    expect(actions).toEqual(expect.arrayContaining(['s3:PutObject', 's3:GetObject']))
    expect(actions.some((a) => /s3:Delete|s3:\*|s3:PutBucket/.test(a))).toBe(false)
  })
})

describe('HU-517 · rol de cdk diff', () => {
  it('solo lo asume el repositorio indicado por OIDC', () => {
    const t = Template.fromStack(new CiDiffStack(new App(), 'D', { githubRepo: 'acme/merkiai' }))
    t.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: { Statement: [Match.objectLike({ Condition: { StringEquals: { 'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com' }, StringLike: { 'token.actions.githubusercontent.com:sub': 'repo:acme/merkiai:*' } } })] },
    })
  })
  it('rechaza un repositorio mal escrito', () => {
    expect(() => new CiDiffStack(new App(), 'D', { githubRepo: 'nada' })).toThrow()
  })
})
