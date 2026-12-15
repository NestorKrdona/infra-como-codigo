import { Stack, StackProps, CfnOutput, Duration } from 'aws-cdk-lib'
import { Construct } from 'constructs'
import * as iam from 'aws-cdk-lib/aws-iam'

/**
 * HU-517 · Rol de solo lectura para `cdk diff` desde GitHub Actions (OIDC, sin
 * llaves guardadas en GitHub). Solo lo pueden asumir los workflows del repositorio
 * indicado; puede leer CloudFormation y asumir el rol de lookup del bootstrap de
 * CDK. No puede desplegar ni cambiar nada.
 */
export interface CiDiffStackProps extends StackProps {
  /** `owner/repo` de GitHub. */
  githubRepo: string
  /** Crear el proveedor OIDC (solo una vez por cuenta). */
  createOidcProvider?: boolean
}

export class CiDiffStack extends Stack {
  constructor(scope: Construct, id: string, props: CiDiffStackProps) {
    super(scope, id, props)
    if (!/^[\w.-]+\/[\w.-]+$/.test(props.githubRepo)) throw new Error(`githubRepo inválido: ${props.githubRepo}`)
    const providerArn = props.createOidcProvider === false
      ? `arn:aws:iam::${this.account}:oidc-provider/token.actions.githubusercontent.com`
      : new iam.OpenIdConnectProvider(this, 'GithubOidc', { url: 'https://token.actions.githubusercontent.com', clientIds: ['sts.amazonaws.com'] }).openIdConnectProviderArn

    const role = new iam.Role(this, 'CdkDiffRole', {
      roleName: 'merkiai-github-cdk-diff',
      maxSessionDuration: Duration.hours(1),
      description: 'GitHub Actions · cdk diff de solo lectura (HU-517)',
      assumedBy: new iam.WebIdentityPrincipal(providerArn, {
        StringEquals: { 'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com' },
        StringLike: { 'token.actions.githubusercontent.com:sub': `repo:${props.githubRepo}:*` },
      }),
    })
    role.addToPolicy(new iam.PolicyStatement({
      actions: ['cloudformation:DescribeStacks', 'cloudformation:GetTemplate', 'cloudformation:ListStacks', 'cloudformation:DescribeStackResources', 'ssm:GetParameter'],
      resources: ['*'],
    }))
    role.addToPolicy(new iam.PolicyStatement({
      actions: ['sts:AssumeRole'],
      resources: [`arn:aws:iam::${this.account}:role/cdk-*-lookup-role-*`],
    }))
    new CfnOutput(this, 'CdkDiffRoleArn', { value: role.roleArn, description: 'Variable AWS_CDK_DIFF_ROLE_ARN del repositorio' })
  }
}
