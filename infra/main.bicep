// Miles – Azure resources for milestone 1, sized for a $150 credit.
// Deploy: az deployment group create -g <rg> -f infra/main.bicep -p infra/main.parameters.json
// Free or near-free tiers throughout; see docs/setup.md for the cost table.

targetScope = 'resourceGroup'

@description('Region for all resources except the bot registration (global).')
param location string = resourceGroup().location

@description('Short prefix for resource names.')
@maxLength(8)
param prefix string = 'miles'

@description('Client ID of the Miles Microsoft Entra app registration (bot + Microsoft Graph), created in the Microsoft 365 tenant.')
param botAppId string

@description('Tenant ID of the Microsoft 365 tenant that holds the app registration and Microsoft Teams.')
param m365TenantId string

@description('Object ID of the person deploying, given Key Vault Secrets Officer to add the bot secret (and the OpenAI key if modelProvider is openai).')
param deployerObjectId string

@description('azure: Azure OpenAI models in a Microsoft Foundry resource, billed to this subscription, signed in with managed identity (no key). openai: the OpenAI API with a key in Key Vault (openai-api-key).')
@allowed(['azure', 'openai'])
param modelProvider string = 'azure'

@description('Model used by the agent. For azure it is also the deployment name.')
param modelName string = 'gpt-4.1-mini'

@description('Version of modelName to deploy (azure only).')
param modelVersion string = '2025-04-14'

@description('Embedding model for knowledge search. For azure it is also the deployment name.')
param embeddingModel string = 'text-embedding-3-small'

@description('Version of embeddingModel to deploy (azure only).')
param embeddingVersion string = '1'

@description('Rate limit for the chat model deployment, in thousands of tokens per minute. Pay-per-token: this costs nothing by itself. 30 was too low for a kickoff turn.')
param chatModelCapacity int = 200

@description('Rate limit for the embedding model deployment, in thousands of tokens per minute. Pay-per-token: this costs nothing by itself.')
param modelCapacity int = 30

@description('Azure AI Search tier. Only one free service is allowed per subscription.')
@allowed(['free', 'basic'])
param searchSku string = 'free'

@description('App Service plan SKU for the bot host. F1 is free; B1 costs about $13/month. Some subscriptions have no F1 quota.')
@allowed(['F1', 'B1'])
param botPlanSku string = 'F1'

@description('Region for the bot host only. Defaults to location; set it where the subscription has App Service quota for botPlanSku.')
param botLocation string = location

@description('Region for Azure SQL only. Defaults to location; set it when a region is not accepting new SQL servers.')
param sqlLocation string = location

var suffix = take(uniqueString(resourceGroup().id), 6)
var names = {
  logs: '${prefix}-logs-${suffix}'
  insights: '${prefix}-ai-${suffix}'
  storage: toLower(take('${prefix}st${suffix}', 24))
  vault: '${prefix}-kv-${suffix}'
  // A SQL server in another region gets its own name: a failed create can keep the name reserved in the first region.
  sql: sqlLocation == location ? '${prefix}-sql-${suffix}' : '${prefix}-sql-${suffix}-${sqlLocation}'
  db: 'miles'
  search: '${prefix}-search-${suffix}'
  botPlan: '${prefix}-botplan-${suffix}'
  botApp: '${prefix}-bot-${suffix}'
  funcPlan: '${prefix}-funcplan-${suffix}'
  funcApp: '${prefix}-tools-${suffix}'
  bot: '${prefix}-bot-${suffix}'
  foundry: '${prefix}-foundry-${suffix}'
}
var tags = { project: 'miles', data: 'synthetic' }

// Built-in role definition IDs
var roles = {
  openAiUser: '5e0bd9bd-7b93-4f28-af87-19fc36ad61bd'
  kvSecretsUser: '4633458b-17de-408a-b874-0445c86b69e6'
  kvSecretsOfficer: 'b86a8fe4-44ce-4948-aee5-eccb2c155cd7'
  blobOwner: 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b'
  queueContributor: '974c5e8b-45b9-4653-ba55-5f855dd0fb88'
  tableContributor: '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3'
}

// Model settings shared by the tools and the bot.
var useAzureModels = modelProvider == 'azure'
var modelSettings = useAzureModels
  ? [
      { name: 'MODEL_PROVIDER', value: 'azure' }
      { name: 'MODEL_ENDPOINT', value: 'https://${names.foundry}.openai.azure.com' }
      { name: 'MODEL_NAME', value: modelName }
      { name: 'EMBEDDING_MODEL', value: embeddingModel }
    ]
  : [
      { name: 'MODEL_PROVIDER', value: 'openai' }
      { name: 'MODEL_NAME', value: modelName }
      { name: 'EMBEDDING_MODEL', value: embeddingModel }
      { name: 'MODEL_API_KEY', value: '@Microsoft.KeyVault(${kvRef}openai-api-key)' }
    ]

// ---------- Monitoring (daily cap protects the credit) ----------
resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: names.logs
  location: location
  tags: tags
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
    workspaceCapping: { dailyQuotaGb: json('0.5') }
  }
}

resource insights 'Microsoft.Insights/components@2020-02-02' = {
  name: names.insights
  location: location
  tags: tags
  kind: 'web'
  properties: { Application_Type: 'web', WorkspaceResourceId: logs.id }
}

// ---------- Storage (Functions runtime + deployment package) ----------
resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: names.storage
  location: location
  tags: tags
  sku: { name: 'Standard_LRS' }
  kind: 'StorageV2'
  properties: {
    minimumTlsVersion: 'TLS1_2'
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
}

resource deployContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'deploymentpackage'
}

// ---------- Key Vault (RBAC) ----------
resource vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: names.vault
  location: location
  tags: tags
  properties: {
    tenantId: subscription().tenantId
    sku: { family: 'A', name: 'standard' }
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 7
  }
}

// ---------- Azure AI Search ----------
resource search 'Microsoft.Search/searchServices@2023-11-01' = {
  name: names.search
  location: location
  tags: tags
  sku: { name: searchSku }
  properties: { replicaCount: 1, partitionCount: 1, hostingMode: 'default' }
}

resource searchKeySecret 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: vault
  name: 'search-api-key'
  properties: { value: search.listAdminKeys().primaryKey }
}

// ---------- Azure Functions (Flex Consumption) – Miles tools ----------
resource funcPlan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: names.funcPlan
  location: location
  tags: tags
  kind: 'functionapp'
  sku: { name: 'FC1', tier: 'FlexConsumption' }
  properties: { reserved: true }
}

var kvRef = 'VaultName=${vault.name};SecretName='

resource funcApp 'Microsoft.Web/sites@2024-04-01' = {
  name: names.funcApp
  location: location
  tags: tags
  kind: 'functionapp,linux'
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: funcPlan.id
    httpsOnly: true
    keyVaultReferenceIdentity: 'SystemAssigned'
    functionAppConfig: {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${storage.properties.primaryEndpoints.blob}deploymentpackage'
          authentication: { type: 'SystemAssignedIdentity' }
        }
      }
      scaleAndConcurrency: { maximumInstanceCount: 40, instanceMemoryMB: 2048 }
      runtime: { name: 'node', version: '22' }
    }
    siteConfig: {
      minTlsVersion: '1.2'
      appSettings: concat([
        { name: 'AzureWebJobsStorage__accountName', value: storage.name }
        { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: insights.properties.ConnectionString }
        { name: 'MILES_DATA', value: 'azure' }
        { name: 'SQL_SERVER', value: '${names.sql}${environment().suffixes.sqlServerHostname}' }
        { name: 'SQL_DATABASE', value: names.db }
        { name: 'SEARCH_ENDPOINT', value: 'https://${search.name}.search.windows.net' }
        { name: 'SEARCH_INDEX', value: 'miles-knowledge' }
        { name: 'SEARCH_API_KEY', value: '@Microsoft.KeyVault(${kvRef}search-api-key)' }
        { name: 'GRAPH_TENANT_ID', value: m365TenantId }
        { name: 'GRAPH_CLIENT_ID', value: botAppId }
        { name: 'GRAPH_CLIENT_SECRET', value: '@Microsoft.KeyVault(${kvRef}bot-client-secret)' }
      ], modelSettings)
    }
  }
}

// ---------- Azure SQL Database (free offer). The tools app's identity is the Entra admin; no SQL passwords. ----------
resource sqlServer 'Microsoft.Sql/servers@2023-08-01-preview' = {
  name: names.sql
  location: sqlLocation
  tags: tags
  properties: {
    minimalTlsVersion: '1.2'
    publicNetworkAccess: 'Enabled'
    administrators: {
      administratorType: 'ActiveDirectory'
      azureADOnlyAuthentication: true
      login: funcApp.name
      sid: funcApp.identity.principalId
      tenantId: subscription().tenantId
      principalType: 'Application'
    }
  }
}

resource sqlAllowAzure 'Microsoft.Sql/servers/firewallRules@2023-08-01-preview' = {
  parent: sqlServer
  name: 'AllowAzureServices'
  properties: { startIpAddress: '0.0.0.0', endIpAddress: '0.0.0.0' }
}

resource sqlDb 'Microsoft.Sql/servers/databases@2023-08-01-preview' = {
  parent: sqlServer
  name: names.db
  location: sqlLocation
  tags: tags
  sku: { name: 'GP_S_Gen5_2', tier: 'GeneralPurpose', family: 'Gen5', capacity: 2 }
  properties: {
    useFreeLimit: true
    freeLimitExhaustionBehavior: 'AutoPause'
    autoPauseDelay: 60
    minCapacity: json('0.5')
    maxSizeBytes: 34359738368
  }
}

// ---------- Bot host: App Service F1 (free) ----------
resource botPlan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: names.botPlan
  location: botLocation
  tags: tags
  kind: 'linux'
  sku: { name: botPlanSku, tier: botPlanSku == 'F1' ? 'Free' : 'Basic' }
  properties: { reserved: true }
}

resource botApp 'Microsoft.Web/sites@2024-04-01' = {
  name: names.botApp
  location: botLocation
  tags: tags
  kind: 'app,linux'
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: botPlan.id
    httpsOnly: true
    keyVaultReferenceIdentity: 'SystemAssigned'
    siteConfig: {
      linuxFxVersion: 'NODE|22-lts'
      appCommandLine: 'node index.mjs'
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      appSettings: concat([
        { name: 'SCM_DO_BUILD_DURING_DEPLOYMENT', value: 'false' }
        { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: insights.properties.ConnectionString }
        { name: 'clientId', value: botAppId }
        { name: 'tenantId', value: m365TenantId }
        { name: 'clientSecret', value: '@Microsoft.KeyVault(${kvRef}bot-client-secret)' }
        { name: 'TOOLS_URL', value: 'https://${funcApp.properties.defaultHostName}' }
        { name: 'TOOLS_KEY', value: '@Microsoft.KeyVault(${kvRef}tools-key)' }
      ], modelSettings)
    }
  }
}

// ---------- Azure Bot Service (F0) with the Microsoft Teams channel ----------
resource bot 'Microsoft.BotService/botServices@2022-09-15' = {
  name: names.bot
  location: 'global'
  tags: tags
  kind: 'azurebot'
  sku: { name: 'F0' }
  properties: {
    displayName: 'Miles'
    endpoint: 'https://${botApp.properties.defaultHostName}/api/messages'
    msaAppId: botAppId
    msaAppType: 'SingleTenant'
    msaAppTenantId: m365TenantId
  }
}

resource teamsChannel 'Microsoft.BotService/botServices/channels@2022-09-15' = {
  parent: bot
  name: 'MsTeamsChannel'
  location: 'global'
  properties: {
    channelName: 'MsTeamsChannel'
    properties: { isEnabled: true }
  }
}

// ---------- Microsoft Foundry (Azure OpenAI) models, pay per token ----------
resource foundry 'Microsoft.CognitiveServices/accounts@2024-10-01' = if (useAzureModels) {
  name: names.foundry
  location: location
  tags: tags
  kind: 'AIServices'
  sku: { name: 'S0' }
  identity: { type: 'SystemAssigned' }
  properties: {
    customSubDomainName: names.foundry
    // Keyless: only Microsoft Entra ID (the apps' managed identities) can call the models.
    disableLocalAuth: true
    publicNetworkAccess: 'Enabled'
  }
}

resource chatDeployment 'Microsoft.CognitiveServices/accounts/deployments@2024-10-01' = if (useAzureModels) {
  parent: foundry
  name: modelName
  sku: { name: 'GlobalStandard', capacity: chatModelCapacity }
  properties: {
    model: { format: 'OpenAI', name: modelName, version: modelVersion }
    versionUpgradeOption: 'OnceNewDefaultVersionAvailable'
  }
}

resource embeddingDeployment 'Microsoft.CognitiveServices/accounts/deployments@2024-10-01' = if (useAzureModels) {
  parent: foundry
  name: embeddingModel
  // One deployment at a time per account.
  dependsOn: [chatDeployment]
  sku: { name: 'GlobalStandard', capacity: modelCapacity }
  properties: {
    model: { format: 'OpenAI', name: embeddingModel, version: embeddingVersion }
    versionUpgradeOption: 'OnceNewDefaultVersionAvailable'
  }
}

// ---------- Role assignments ----------
resource funcBlob 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage
  name: guid(storage.id, funcApp.id, roles.blobOwner)
  properties: { principalId: funcApp.identity.principalId, principalType: 'ServicePrincipal', roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.blobOwner) }
}

resource funcQueue 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage
  name: guid(storage.id, funcApp.id, roles.queueContributor)
  properties: { principalId: funcApp.identity.principalId, principalType: 'ServicePrincipal', roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.queueContributor) }
}

resource funcTable 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage
  name: guid(storage.id, funcApp.id, roles.tableContributor)
  properties: { principalId: funcApp.identity.principalId, principalType: 'ServicePrincipal', roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.tableContributor) }
}

resource funcVault 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: vault
  name: guid(vault.id, funcApp.id, roles.kvSecretsUser)
  properties: { principalId: funcApp.identity.principalId, principalType: 'ServicePrincipal', roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.kvSecretsUser) }
}

resource botVault 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: vault
  name: guid(vault.id, botApp.id, roles.kvSecretsUser)
  properties: { principalId: botApp.identity.principalId, principalType: 'ServicePrincipal', roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.kvSecretsUser) }
}

resource deployerVault 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: vault
  name: guid(vault.id, deployerObjectId, roles.kvSecretsOfficer)
  properties: { principalId: deployerObjectId, principalType: 'User', roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.kvSecretsOfficer) }
}

resource funcModels 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (useAzureModels) {
  scope: foundry
  name: guid(foundry.id, funcApp.id, roles.openAiUser)
  properties: { principalId: funcApp.identity.principalId, principalType: 'ServicePrincipal', roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.openAiUser) }
}

resource botModels 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (useAzureModels) {
  scope: foundry
  name: guid(foundry.id, botApp.id, roles.openAiUser)
  properties: { principalId: botApp.identity.principalId, principalType: 'ServicePrincipal', roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.openAiUser) }
}

output botAppName string = botApp.name
output botEndpoint string = 'https://${botApp.properties.defaultHostName}/api/messages'
output toolsAppName string = funcApp.name
output toolsUrl string = 'https://${funcApp.properties.defaultHostName}'
output keyVaultName string = vault.name
output searchName string = search.name
output sqlServer string = sqlServer.properties.fullyQualifiedDomainName
output modelProvider string = modelProvider
output modelEndpoint string = useAzureModels ? 'https://${names.foundry}.openai.azure.com' : ''
